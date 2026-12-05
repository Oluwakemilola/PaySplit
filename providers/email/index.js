import { createSmtpEmailAdapter } from './smtp.adapter.js';

export function createEmailProvider(env, customAdapter = null) {
  if (customAdapter) {
    return customAdapter;
  }
  return createSmtpEmailAdapter(env);
}
