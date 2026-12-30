export const GREENAPI_WHATSAPP_CONNECTOR = "greenapi_whatsapp";
export const GREENAPI_TELEGRAM_CONNECTOR = "greenapi_telegram";

export type GreenApiChannelType = "whatsapp" | "telegram";

/**
 * Returns Bitrix connector id for a GREEN-API channel.
 */
export function connectorIdForChannel(channelType: GreenApiChannelType): string {
	return channelType === "telegram" ? GREENAPI_TELEGRAM_CONNECTOR : GREENAPI_WHATSAPP_CONNECTOR;
}

/**
 * Returns channel type for a Bitrix connector id.
 */
export function channelTypeForConnector(connectorId: string): GreenApiChannelType {
	if (connectorId === GREENAPI_TELEGRAM_CONNECTOR) {
		return "telegram";
	}
	if (connectorId === GREENAPI_WHATSAPP_CONNECTOR) {
		return "whatsapp";
	}
	throw new Error(`Unknown GREEN-API connector: ${connectorId}`);
}

/**
 * Maps Bitrix CRM entity type id to Open Lines CRM_ENTITY_TYPE.
 */
export function crmEntityTypeFromId(entityTypeId: number): "lead" | "deal" | "contact" | "company" {
	if (entityTypeId === 1) return "lead";
	if (entityTypeId === 2) return "deal";
	if (entityTypeId === 3) return "contact";
	if (entityTypeId === 4) return "company";
	throw new Error(`Unsupported CRM entity type: ${entityTypeId}`);
}
