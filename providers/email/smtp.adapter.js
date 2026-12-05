import nodemailer from 'nodemailer';

export function createSmtpEmailAdapter(env) {
  const transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    auth: {
      user: env.SMTP_USER,
      pass: env.SMTP_PASS
    }
  });

  return {
    async send({ to, subject, text, html }) {
      const info = await transporter.sendMail({
        from: env.EMAIL_FROM,
        to,
        subject,
        text,
        html
      });
      return {
        messageId: info.messageId,
        accepted: info.accepted
      };
    }
  };
}
