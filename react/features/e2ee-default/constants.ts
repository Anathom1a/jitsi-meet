/**
 * Chusoft: the JWT feature which turns end-to-end encryption on by default. The billing service
 * (chusoft-billing) sets {@code context.features.e2ee = "true"} for the "Business" plan.
 */
export const E2EE_DEFAULT_FEATURE = 'e2ee';

/**
 * Webinar rooms: visitors receive media through visitor nodes which do not support E2EE.
 */
export const WEBINAR_ROOM_PREFIX = 'vebinar-';

/**
 * How long to wait after a participant joins before checking that their client supports E2EE.
 */
export const E2EE_SUPPORT_CHECK_DELAY_MS = 5000;
