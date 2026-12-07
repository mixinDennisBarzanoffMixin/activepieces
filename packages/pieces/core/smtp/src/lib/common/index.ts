import nodemailer from 'nodemailer';

export const smtpCommon = {
  constructConfig(auth: smtpAuthParams) {
    const hasCredentials = auth.email && auth.password;
    return {
      host: auth.host,
      port: auth.port,
      requireTLS: auth.TLS,
      ...(hasCredentials
        ? { auth: { user: auth.email, pass: auth.password } }
        : {}),
      connectionTimeout: 5000,
      greetingTimeout: 5000,
      socketTimeout: 5000,
      secure: auth.port === 465,
    };
  },
  createSMTPTransport(auth: smtpAuthParams) {
    const smtpOptions = smtpCommon.constructConfig(auth);
    const transporter = nodemailer.createTransport(smtpOptions);
    return transporter;
  },
};

export type smtpAuthParams = {
  host: string;
  email?: string;
  password?: string;
  port: number;
  TLS: boolean;
};
