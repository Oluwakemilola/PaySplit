import jwt from 'jsonwebtoken';
import { Session } from '../models/Session.js';
import { User } from '../models/User.js';
import { ApiError } from '../utils/ApiError.js';

/**
 * Responsibility: Authenticate requests using Bearer JWT access tokens and verify active session state.
 * Inputs: Authorization header, JWT_ACCESS_SECRET, and Session/User lookup models.
 * Outputs: Populates req.user and req.sessionId or forwards 401 ApiError.
 * Dependencies: jsonwebtoken, models/Session.js, models/User.js, utils/ApiError.js.
 */
export function createAuthenticateMiddleware({
  env,
  SessionModel = Session,
  UserModel = User
}) {
  return async (req, _res, next) => {
    const authHeader = req.get('authorization') || '';
    const [scheme, token] = authHeader.split(' ');
    if (scheme !== 'Bearer' || !token) {
      return next(ApiError.unauthorized('Missing or invalid authorization token', 'UNAUTHORIZED'));
    }

    let payload;
    try {
      payload = jwt.verify(token, env.JWT_ACCESS_SECRET);
    } catch {
      return next(ApiError.unauthorized('Invalid or expired access token', 'UNAUTHORIZED'));
    }

    if (!payload?.sub || !payload?.sid) {
      return next(ApiError.unauthorized('Invalid access token payload', 'UNAUTHORIZED'));
    }

    // Checking the backing Session ensures logout and password reset immediately revoke access tokens.
    const session = await SessionModel.findOne({
      _id: payload.sid,
      userId: payload.sub,
      revokedAt: null,
      expiresAt: { $gt: new Date() }
    }).lean();

    if (!session) {
      return next(ApiError.unauthorized('Session is no longer active', 'SESSION_REVOKED'));
    }

    const user = await UserModel.findById(payload.sub).lean();
    if (!user) {
      return next(ApiError.unauthorized('Account not found', 'UNAUTHORIZED'));
    }

    req.sessionId = String(session._id);
    req.user = {
      id: String(user._id),
      role: user.role,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      emailVerified: Boolean(user.emailVerified),
      kycStatus: user.kycStatus
    };

    return next();
  };
}
