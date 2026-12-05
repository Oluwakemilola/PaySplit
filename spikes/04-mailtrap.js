import dotenv from 'dotenv';
import nodemailer from 'nodemailer';

dotenv.config({ path: `.env.${process.env.NODE_ENV || 'development'}.local` });

const host = process.env.SMTP_HOST || 'sandbox.smtp.mailtrap.io';
const port = Number(process.env.SMTP_PORT || 2525);
const user = process.env.SMTP_USER;
const pass = process.env.SMTP_PASS;
const from = process.env.EMAIL_FROM || 'PaySplit <no-reply@paysplit.local>';

if (!user || !pass) {
  console.error('SMTP_USER and SMTP_PASS are required in .env.development.local');
  process.exit(1);
}

async function run() {
  const transporter = nodemailer.createTransport({
    host,
    port,
    auth: { user, pass }
  });

  await transporter.verify();
  console.log(`SMTP connection verified against ${host}:${port}.`);

  const info = await transporter.sendMail({
    from,
    to: 'spike-recipient@paysplit.local',
    subject: 'PaySplit Phase 0 Mailtrap Spike',
    text: 'Mailtrap SMTP sandbox integration works.',
    html: '<p>Mailtrap SMTP sandbox integration works.</p>'
  });

  console.log('Test email sent:', {
    messageId: info.messageId,
    accepted: info.accepted,
    response: info.response
  });
}

run().catch((err) => {
  console.error('Mailtrap spike error:', err.message);
  process.exit(1);
});
