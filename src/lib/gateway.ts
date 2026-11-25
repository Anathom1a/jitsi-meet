import { getConfig } from "./config";
import { MockGateway, type PaymentGateway, YooKassaGateway } from "./yookassa";

const globalForGateway = globalThis as unknown as { chusoftGateway?: PaymentGateway };

/**
 * ЮKassa, если заданы YOOKASSA_SHOP_ID и YOOKASSA_SECRET_KEY, иначе — заглушка.
 * В продакшене без ключей запуск запрещён, чтобы случайно не «продавать» бесплатно.
 */
export function getGateway(): PaymentGateway {
  if (!globalForGateway.chusoftGateway) {
    const config = getConfig();

    if (config.yookassaShopId && config.yookassaSecretKey) {
      globalForGateway.chusoftGateway = new YooKassaGateway(config.yookassaShopId, config.yookassaSecretKey);
    } else if (config.isProduction) {
      throw new Error("YOOKASSA_SHOP_ID и YOOKASSA_SECRET_KEY обязательны в продакшене");
    } else {
      globalForGateway.chusoftGateway = new MockGateway(config.appUrl);
    }
  }

  return globalForGateway.chusoftGateway;
}
