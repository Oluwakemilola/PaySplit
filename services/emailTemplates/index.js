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

export function salaryReceivedTemplate({ firstName, formattedAmount, reference }) {
  const safeName = escapeHtml(firstName);
  const safeAmount = escapeHtml(formattedAmount);
  const safeRef = escapeHtml(reference);
  return {
    subject: `Salary received: ${formattedAmount}`,
    text: `Hello ${firstName},\n\nWe confirmed an incoming payment of ${formattedAmount} to your PaySplit salary account (Ref: ${reference}).`,
    html: `<p>Hello ${safeName},</p><p>We confirmed an incoming payment of <strong>${safeAmount}</strong> to your PaySplit salary account (Ref: <code>${safeRef}</code>).</p>`
  };
}

export function splitExecutedTemplate({ firstName, status, formattedAllocated, formattedRemainder }) {
  const safeName = escapeHtml(firstName);
  const safeStatus = escapeHtml(status);
  const safeAllocated = escapeHtml(formattedAllocated);
  const safeRemainder = escapeHtml(formattedRemainder);
  return {
    subject: `Salary split ${status.toLowerCase().replace(/_/g, ' ')}`,
    text: `Hello ${firstName},\n\nYour salary split status is ${status}.\nAllocated: ${formattedAllocated}\nRemaining in collection account: ${formattedRemainder}`,
    html: `<p>Hello ${safeName},</p><p>Your salary split status is <strong>${safeStatus}</strong>.</p><p>Allocated: ${safeAllocated}<br/>Remaining in collection account: ${safeRemainder}</p>`
  };
}

export function transferFailedTemplate({ firstName, beneficiaryName, formattedAmount, reason }) {
  const safeName = escapeHtml(firstName);
  const safeBen = escapeHtml(beneficiaryName);
  const safeAmount = escapeHtml(formattedAmount);
  const safeReason = escapeHtml(reason || 'Transfer could not be completed by the provider');
  return {
    subject: `Transfer failed: ${formattedAmount} to ${beneficiaryName}`,
    text: `Hello ${firstName},\n\nYour transfer of ${formattedAmount} to ${beneficiaryName} failed (${reason || 'provider rejection'}). The reserved amount has been returned to your collection balance.`,
    html: `<p>Hello ${safeName},</p><p>Your transfer of <strong>${safeAmount}</strong> to <strong>${safeBen}</strong> failed (${safeReason}).</p><p>The reserved funds have been returned to your collection balance.</p>`
  };
}

export function disbursementReceiptTemplate({ firstName, beneficiaryName, formattedAmount, reference }) {
  const safeName = escapeHtml(firstName);
  const safeBen = escapeHtml(beneficiaryName);
  const safeAmount = escapeHtml(formattedAmount);
  const safeRef = escapeHtml(reference);
  return {
    subject: `Disbursement receipt: ${formattedAmount} to ${beneficiaryName}`,
    text: `Hello ${firstName},\n\nYour transfer of ${formattedAmount} to ${beneficiaryName} succeeded.\nReference: ${reference}`,
    html: `<p>Hello ${safeName},</p><p>Your transfer of <strong>${safeAmount}</strong> to <strong>${safeBen}</strong> succeeded.</p><p>Reference: <code>${safeRef}</code></p>`
  };
}

export function upcomingSplitTemplate({ firstName, expectedDate, activeRulesCount }) {
  const safeName = escapeHtml(firstName);
  const safeDate = escapeHtml(expectedDate);
  return {
    subject: `Upcoming expected salary split on ${expectedDate}`,
    text: `Hello ${firstName},\n\nYour expected salary date is ${expectedDate}. You currently have ${activeRulesCount} active split rule(s) ready to run once your salary payment is confirmed.`,
    html: `<p>Hello ${safeName},</p><p>Your expected salary date is <strong>${safeDate}</strong>. You have <strong>${activeRulesCount}</strong> active split rule(s) ready once salary arrives.</p>`
  };
}

export function monthlySummaryTemplate({
  firstName,
  monthLabel,
  formattedSalary,
  formattedAllocated,
  formattedRemainder
}) {
  const safeName = escapeHtml(firstName);
  const safeMonth = escapeHtml(monthLabel);
  const safeSalary = escapeHtml(formattedSalary);
  const safeAllocated = escapeHtml(formattedAllocated);
  const safeRemainder = escapeHtml(formattedRemainder);
  return {
    subject: `PaySplit monthly summary for ${monthLabel}`,
    text: `Hello ${firstName},\n\nSummary for ${monthLabel}:\nSalary received: ${formattedSalary}\nTotal allocated: ${formattedAllocated}\nCollection balance: ${formattedRemainder}`,
    html: `<p>Hello ${safeName},</p><p>Summary for <strong>${safeMonth}</strong>:</p><ul><li>Salary received: ${safeSalary}</li><li>Total allocated: ${safeAllocated}</li><li>Collection balance: ${safeRemainder}</li></ul>`
  };
}
