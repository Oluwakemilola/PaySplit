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

export function kycResultTemplate({ firstName, status, reason = null }) {
  const safeName = escapeHtml(firstName);
  const safeStatus = escapeHtml(status);
  const nextMessage =
    status === 'APPROVED'
      ? 'Your identity verification is approved. You can now provision your salary account and activate split rules.'
      : reason || 'Please review your verification status in PaySplit for the next step.';
  const safeNext = escapeHtml(nextMessage);

  return {
    subject: `PaySplit identity verification update: ${status}`,
    text: `Hello ${firstName},\n\nYour KYC verification status is now: ${status}.\n${nextMessage}`,
    html: `<p>Hello ${safeName},</p><p>Your KYC verification status is now: <strong>${safeStatus}</strong>.</p><p>${safeNext}</p>`
  };
}
