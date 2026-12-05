function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function welcomeVerifyTemplate({ firstName, otp, expiresMinutes }) {
  const safeName = escapeHtml(firstName);
  const safeOtp = escapeHtml(otp);
  return {
    subject: 'Verify your PaySplit email address',
    text: `Hello ${firstName},\n\nYour PaySplit verification code is ${otp}. It expires in ${expiresMinutes} minutes.\n\nIf you did not create an account, you can ignore this email.`,
    html: `<p>Hello ${safeName},</p><p>Your PaySplit verification code is <strong>${safeOtp}</strong>. It expires in ${expiresMinutes} minutes.</p><p>If you did not create an account, you can ignore this email.</p>`
  };
}

export function passwordResetTemplate({ firstName, otp, expiresMinutes }) {
  const safeName = escapeHtml(firstName);
  const safeOtp = escapeHtml(otp);
  return {
    subject: 'PaySplit password reset code',
    text: `Hello ${firstName},\n\nYour password reset code is ${otp}. It expires in ${expiresMinutes} minutes.\n\nIf you did not request a reset, please secure your account immediately.`,
    html: `<p>Hello ${safeName},</p><p>Your password reset code is <strong>${safeOtp}</strong>. It expires in ${expiresMinutes} minutes.</p><p>If you did not request a reset, please secure your account immediately.</p>`
  };
}

export function securityAlertTemplate({ firstName, summary, ip, timestamp }) {
  const safeName = escapeHtml(firstName);
  const safeSummary = escapeHtml(summary);
  const safeIp = escapeHtml(ip || 'unknown');
  const safeTime = escapeHtml(timestamp);
  return {
    subject: 'PaySplit security alert',
    text: `Hello ${firstName},\n\nSecurity notice: ${summary}\nTime: ${timestamp}\nIP: ${ip || 'unknown'}\n\nIf this was not you, reset your password immediately.`,
    html: `<p>Hello ${safeName},</p><p>Security notice: <strong>${safeSummary}</strong></p><p>Time: ${safeTime}<br/>IP: ${safeIp}</p><p>If this was not you, reset your password immediately.</p>`
  };
}
