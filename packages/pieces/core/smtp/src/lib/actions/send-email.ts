import { Property, createAction } from '@activepieces/pieces-framework';
import { smtpAuth } from '../auth';
import { smtpCommon } from '../common';
import { Attachment, Headers } from 'nodemailer/lib/mailer';
import mime from 'mime-types';

export const sendEmail = createAction({
  auth: smtpAuth,
  name: 'send-email',
  displayName: 'Send Email',
  description: 'Send an email using a custom SMTP server.',
  effect: 'non_idempotent',
  props: {
    from: Property.ShortText({
      displayName: 'From Email',
      required: true,
    }),
    senderName: Property.ShortText({
      displayName: "Sender Name",
      required: false,
    }),
    to: Property.Array({
      displayName: 'To',
      required: true,
    }),
    cc: Property.Array({
      displayName: 'CC',
      required: false,
    }),
    replyTo: Property.ShortText({
      displayName: 'Reply To',
      required: false,
    }),
    bcc: Property.Array({
      displayName: 'BCC',
      required: false,
    }),
    subject: Property.ShortText({
      displayName: 'Subject',
      required: true,
    }),
    body_type: Property.StaticDropdown({
      displayName: 'Body Type',
      required: true,
      defaultValue: 'plain_text',
      options: {
        disabled: false,
        options: [
          {
            label: 'plain text',
            value: 'plain_text',
          },
          {
            label: 'html',
            value: 'html',
          },
        ],
      },
    }),
    body: Property.LongText({
      displayName: 'Body',
      required: true,
    }),
    customHeaders: Property.Object({
      displayName: 'Custom Headers',
      required: false,
    }),
    attachments: Property.Array({
      displayName: 'Attachments',
      required: false,
      properties: {
        file: Property.File({
          displayName: 'File',
          description: 'File to attach to the email you want to send',
          required: true,
        }),
        name: Property.ShortText({
          displayName: 'Attachment Name',
          description: 'In case you want to change the name of the attachment',
          required: false,
        }),
      }
    }),
  },
  run: async ({ auth, propsValue }) => {
    const smtp = smtpCommon.createSMTPTransport(auth.props);

    const attachments = propsValue.attachments === undefined ? [] : propsValue.attachments;

    const files: Attachment[] = attachments.map((value) => {
      if (!value || typeof value !== 'object' || !('file' in value)) throw new Error('An attachment must be a file.');
      const file = value.file;
      if (!file || typeof file !== 'object' || !('data' in file) || !Buffer.isBuffer(file.data) || !('filename' in file) || typeof file.filename !== 'string') throw new Error('An attachment must be a file.');
      if ('name' in value && value.name !== undefined && typeof value.name !== 'string') throw new Error('An attachment name must be text.');
      const type = 'extension' in file && typeof file.extension === 'string' ? mime.lookup(file.extension) : false;
      return {
        filename: 'name' in value && typeof value.name === 'string' && value.name.length > 0 ? value.name : file.filename,
        content: file.data.toString('base64'),
        contentType: type ? type : undefined,
        encoding: 'base64',
      };
    });

    const mail = {
      from: propsValue.senderName ? { name: propsValue.senderName, address: propsValue.from } : propsValue.from,
      to: propsValue.to.join(','),
      cc: propsValue.cc?.join(','),
      inReplyTo: propsValue.replyTo,
      bcc: propsValue.bcc?.join(','),
      subject: propsValue.subject,
      text: propsValue.body_type === 'plain_text' ? propsValue.body : undefined,
      html: propsValue.body_type === 'html' ? propsValue.body : undefined,
      attachments: files,
      headers: headers(propsValue.customHeaders),
    };

    return await smtp.sendMail(mail);
  },
});

function headers(value: unknown): Headers | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Email headers must be an object.');
  return Object.fromEntries(Object.entries(value).map(([name, value]) => {
    if (typeof value !== 'string') throw new Error('Email header values must be text.');
    return [name, value];
  }));
}
