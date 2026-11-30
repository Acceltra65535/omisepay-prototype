export type SmtpConfig =
  | { kind: 'disabled' }
  | {
      kind: 'configured';
      host: string;
      port: number;
      secure: boolean;
      user: string;
      pass: string;
      fromEmail: string;
      fromName: string;
    };

type ReadEnvironmentValue = (name: string) => string;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function readSmtpConfig(readValue: ReadEnvironmentValue): SmtpConfig {
  const host = readValue('SMTP_HOST').trim();
  const rawPort = readValue('SMTP_PORT').trim();
  const rawSecure = readValue('SMTP_SECURE').trim().toLowerCase();
  const user = readValue('SMTP_USER').trim();
  const pass = readValue('SMTP_PASS');
  const fromEmail = readValue('SMTP_FROM_EMAIL').trim();
  const fromName = readValue('SMTP_FROM_NAME').trim();

  const port = /^\d+$/.test(rawPort) ? Number(rawPort) : Number.NaN;
  const secure = rawSecure === 'true' ? true : rawSecure === 'false' ? false : null;
  if (
    !host ||
    !Number.isInteger(port) || port < 1 || port > 65535 ||
    secure === null ||
    !user ||
    !pass.trim() ||
    !EMAIL_PATTERN.test(fromEmail) ||
    !fromName
  ) {
    return { kind: 'disabled' };
  }

  return { kind: 'configured', host, port, secure, user, pass, fromEmail, fromName };
}
