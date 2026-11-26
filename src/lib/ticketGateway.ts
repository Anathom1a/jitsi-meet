import { getConfig } from "./config";
import { getGateway } from "./gateway";
import { defaultShopGateway, type ShopGatewayFactory } from "./tickets";

/**
 * Шлюз магазина организатора. В разработке ключ test_mock_… подключает заглушку оплаты кабинета
 * (страница /dev/pay), чтобы проверить продажу билетов без настоящей ЮKassa.
 */
export function shopGatewayFactory(): ShopGatewayFactory {
  const config = getConfig();

  return (shopId, secretKey) =>
    !config.isProduction && secretKey.startsWith("test_mock") ? getGateway() : defaultShopGateway(shopId, secretKey);
}
