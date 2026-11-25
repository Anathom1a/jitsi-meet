/**
 * Chusoft: the JWT feature which unlocks premium video quality. The billing service
 * (chusoft-billing) sets {@code context.features.hd = "true"} for paid plans.
 */
export const PREMIUM_QUALITY_FEATURE = 'hd';

/**
 * Camera capture height for premium plans (default Jitsi capture is 720p).
 */
export const PREMIUM_CAMERA_HEIGHT = 1080;

/**
 * Screen sharing frame rate for premium plans (default Jitsi screen sharing is 5 fps).
 */
export const PREMIUM_DESKTOP_FRAME_RATE = {
    min: 5,
    max: 30
};
