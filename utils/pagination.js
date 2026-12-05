import { LIMITS } from '../config/constants.js';

export function parsePagination(query = {}) {
  const rawPage = Number(query.page ?? LIMITS.DEFAULT_PAGE);
  const rawLimit = Number(query.limit ?? LIMITS.DEFAULT_LIMIT);

  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : LIMITS.DEFAULT_PAGE;
  const limit =
    Number.isInteger(rawLimit) && rawLimit >= 1
      ? Math.min(rawLimit, LIMITS.MAX_LIMIT)
      : LIMITS.DEFAULT_LIMIT;

  return {
    page,
    limit,
    skip: (page - 1) * limit
  };
}
