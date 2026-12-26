import { readdir, readFile, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { cwd } from 'node:process'
import { sep } from 'path'
import { Piece, PieceMetadata, pieceTranslation } from '@activepieces/pieces-framework'
import { extractPieceFromModule, isNil, tryCatch } from '@activepieces/shared'
import clearModule from 'clear-module'
import { FastifyBaseLogger } from 'fastify'
import { exceptionHandler } from '../../../helper/exception-handler'
import { AppSystemProp, environmentVariables } from '../../../helper/system/system-props'

const SOURCE_PIECES_PATH = resolve(cwd(), 'packages', 'pieces')

export const filePiecesUtils = (log: FastifyBaseLogger) => ({

    getPackageNameFromFolderPath: async (folderPath: string): Promise<string> => {
        const packageJson = await readFile(join(folderPath, 'package.json'), 'utf-8').then(JSON.parse)
        return packageJson.name
    },

    getPieceDependencies: async (folderPath: string): Promise<Record<string, string> | null> => {
        try {
            const packageJson =  await readFile(join(folderPath, 'package.json'), 'utf-8').then(JSON.parse)
            if (!packageJson.dependencies) {
                return null
            }
            return packageJson.dependencies
        }
        catch (e) {
            return null
        }
    },

    findDistPiecePathByPackageName: async (packageName: string): Promise<string | null> => {
        const paths = await findAllDistPiecesFolders(SOURCE_PIECES_PATH)
        for (const path of paths) {
            try {
                const packageJsonName = await filePiecesUtils(log).getPackageNameFromFolderPath(path)
                if (packageJsonName === packageName) {
                    return path
                }
            }
            catch (e) {
                log.error({
                    name: 'findDistPiecePathByPackageName',
                    message: JSON.stringify(e),
                }, 'Error finding dist piece path by package name')
            }
        }
        return null
    },

    findSourcePiecePathByPieceName: async (pieceName: string): Promise<string | null> => {
        const piecesPath = await findAllPiecesFolder(SOURCE_PIECES_PATH)
        const piecePath = piecesPath.find((p) => p.endsWith(sep + pieceName))
        return piecePath ?? null
    },

    // One damaged piece must not take the others with it, so each is loaded and reported on its own.
    loadDistPiecesMetadata: async (piecesNames: string[]): Promise<DistPieces> => {
        const devPieces = await findAllDistPiecesFolders(SOURCE_PIECES_PATH)
        const paths = devPieces.filter(path => piecesNames.some(name => path.endsWith(sep + name + sep + 'dist')))
        const loaded = await Promise.all(paths.map(async (path) => {
            // The source package.json names the piece: the built one may be what is damaged.
            const name = await filePiecesUtils(log).getPackageNameFromFolderPath(dirname(path))
            const { data, error } = await tryCatch(() => loadPieceFromFolder(path))
            if (isNil(error)) return { name, metadata: data }
            exceptionHandler.handle(new Error(`Installed piece ${name} failed to load`, { cause: error }), log)
            return { name, metadata: null }
        }))
        return {
            pieces: loaded.flatMap((piece) => isNil(piece.metadata) ? [] : [piece.metadata]),
            failed: loaded.filter((piece) => isNil(piece.metadata)).map((piece) => piece.name),
        }
    },


    clearPieceModuleCache: (distFolderPath: string): void => {
        const indexPath = join(distFolderPath, 'src', 'index')
        const packageJsonPath = join(distFolderPath, 'package.json')
        clearModule(indexPath)
        clearModule(packageJsonPath)
    },
})

const findAllPiecesFolder = async (folderPath: string): Promise<string[]> => {
    const files = await readdir(folderPath, { withFileTypes: true })
    // A package is the discovery boundary; its source and build trees are not other pieces.
    if (files.some((file) => file.name === 'package.json' && file.isFile())) return [folderPath]
    return (await Promise.all(files
        .filter((file) => file.isDirectory() && !['node_modules', 'dist', 'framework', 'common'].includes(file.name))
        .map((file) => findAllPiecesFolder(join(folderPath, file.name))))).flat()
}

const findAllDistPiecesFolders = async (sourcePiecesPath: string): Promise<string[]> => {
    const sourceFolders = await findAllPiecesFolder(sourcePiecesPath)
    const distFolders = []
    for (const folder of sourceFolders) {
        const distPath = join(folder, 'dist')
        try {
            const distStats = await stat(distPath)
            if (distStats.isDirectory()) {
                distFolders.push(distPath)
            }
        }
        catch {
            // dist folder doesn't exist for this piece, skip
        }
    }
    return distFolders
}

const loadPieceFromFolder = async (
    folderPath: string,
): Promise<PieceMetadata> => {
    const indexPath = join(folderPath, 'src', 'index')
    const packageJsonPath = join(folderPath, 'package.json')
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const packageJson = require(packageJsonPath)
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const module = require(indexPath)
    const { name: pieceName, version: pieceVersion } = packageJson
    const piece = extractPieceFromModule<Piece>({
        module,
        pieceName,
        pieceVersion,
    })
    const originalMetadata = piece.metadata()
    const loadTranslations = environmentVariables.getBooleanEnvironment(AppSystemProp.LOAD_TRANSLATIONS_FOR_DEV_PIECES)
    const i18n = loadTranslations ? await pieceTranslation.initializeI18n(folderPath) : undefined
    const metadata: PieceMetadata = {
        ...originalMetadata,
        name: pieceName,
        version: pieceVersion,
        authors: piece.authors,
        directoryPath: folderPath,
        i18n,
    }

    return metadata
}

type DistPieces = {
    pieces: PieceMetadata[]
    failed: string[]
}
