export function sendSuccess(res, { statusCode = 200, message = 'OK', data = null, meta = undefined } = {}) {
  const payload = {
    success: true,
    message,
    data
  };
  if (meta !== undefined) {
    payload.meta = meta;
  }
  return res.status(statusCode).json(payload);
}

export function sendCreated(res, { message = 'Created', data = null } = {}) {
  return sendSuccess(res, { statusCode: 201, message, data });
}

export function sendPaginated(res, { message = 'OK', data = [], page, limit, total } = {}) {
  return sendSuccess(res, {
    statusCode: 200,
    message,
    data,
    meta: { page, limit, total }
  });
}
