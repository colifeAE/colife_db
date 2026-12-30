import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaService } from "../prisma/prisma.service";
import { GreenApiLogger } from "@green-api/greenapi-integration";
import axios from "axios";
import { GREENAPI_TELEGRAM_CONNECTOR, GREENAPI_WHATSAPP_CONNECTOR } from "../greenapi/connectors";

export const MESSAGE_SERVICE_SENDER_CODE = "greenapi_wa";

@Injectable()
export class OauthService {
	private readonly logger = GreenApiLogger.getInstance(OauthService.name);

	constructor(
		private readonly configService: ConfigService,
		private readonly prisma: PrismaService,
	) {}

	/**
	 * Saves portal tokens and registers GREEN-API WhatsApp connector + webhooks.
	 */
	async ensurePortalInstall(params: {
		domain: string;
		accessToken: string;
		refreshToken?: string;
		expiresIn?: string | number;
		applicationToken?: string;
	}): Promise<void> {
		const {
			domain,
			accessToken,
			refreshToken = "",
			expiresIn,
			applicationToken = `temp_${Date.now()}`,
		} = params;

		const expiresAt = expiresIn
			? new Date(Date.now() + parseInt(String(expiresIn), 10) * 1000)
			: null;

		await this.prisma.createUser({
			id: domain,
			portalDomain: domain,
			accessToken,
			refreshToken,
			tokenExpiresAt: expiresAt,
			applicationToken,
		});

		this.logger.log(`Bitrix24 app installed for portal: ${domain}`);
		await this.registerMessengerConnector(domain, accessToken);
		await this.registerBitrix24Webhooks(domain, accessToken);
		await this.registerMessageServiceSender(domain, accessToken);
		await this.registerCrmActivityPlacements(domain, accessToken);
	}

	/**
	 * Binds Bitrix events used by the GREEN-API adapter.
	 */
	async registerBitrix24Webhooks(domain: string, accessToken: string): Promise<void> {
		const appUrl = this.configService.get<string>("APP_URL");
		const webhookUrl = `${appUrl}/webhooks/bitrix24`;

		const eventsToRegister = [
			"ONAPPINSTALL",
			"ONAPPUNINSTALL",
			"ONIMCONNECTORMESSAGEADD",
			"ONIMCONNECTORSTATUSDELETE",
			"ONIMCONNECTORLINEDELETE",
		];

		for (const event of eventsToRegister) {
			try {
				await axios.post(`https://${domain}/rest/event.bind?auth=${accessToken}`, {
					event,
					handler: webhookUrl,
					auth_type: 1,
				});
				this.logger.info(`Registered webhook for event: ${event}`, {domain});
			} catch (error: any) {
				this.logger.error(`Failed to register ${event}:`, {
					domain,
					status: error.response?.status,
					data: error.response?.data,
					message: error.message,
				});
			}
		}
	}

	/**
	 * Registers GREEN-API WhatsApp and Telegram connectors in Contact Center.
	 */
	async registerMessengerConnector(domain: string, accessToken: string): Promise<void> {
		await this.registerConnector(domain, accessToken, GREENAPI_WHATSAPP_CONNECTOR, "GREEN-API WhatsApp", this.whatsappIcon());
		await this.registerConnector(domain, accessToken, GREENAPI_TELEGRAM_CONNECTOR, "GREEN-API Telegram", this.telegramIcon());
	}

	/**
	 * Registers one imconnector in Contact Center.
	 */
	private async registerConnector(
		domain: string,
		accessToken: string,
		connectorId: string,
		name: string,
		icon: string,
	): Promise<void> {
		const baseUrl = `https://${domain}/rest`;
		const appUrl = this.configService.get<string>("APP_URL");
		this.logger.log(`Registering GREEN-API connector ${connectorId} for ${domain}`);

		const registerResponse = await axios.post(
			`${baseUrl}/imconnector.register?auth=${accessToken}`,
			{
				ID: connectorId,
				NAME: name,
				PLACEMENT_HANDLER: `${appUrl}/oauth/install`,
				ICON: {
					DATA_IMAGE: "data:image/svg+xml;charset=US-ASCII," + encodeURIComponent(icon),
				},
			},
		);
		if (registerResponse.data.error) {
			throw new Error(`Failed to register connector ${connectorId}: ${registerResponse.data.error_description}`);
		}
		this.logger.log(`Connector ${connectorId} registered successfully for ${domain}`);
	}

	/**
	 * WhatsApp connector icon.
	 */
	private whatsappIcon(): string {
		return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="12" fill="#25D366"/><path fill="#fff" d="M17.5 14.4c-.3-.1-1.6-.8-1.8-.9-.2-.1-.4-.1-.6.1-.2.3-.7.9-.8 1-.2.2-.3.2-.6.1-1.6-.8-2.6-1.4-3.7-3.2-.3-.5.3-.4.8-1.5.1-.2 0-.4 0-.5 0-.1-.6-1.4-.8-1.9-.2-.5-.4-.4-.6-.4h-.5c-.2 0-.5.1-.7.3-.3.3-1 1-1 2.4s1 2.8 1.2 3c.1.2 2 3.1 4.9 4.3 1.8.8 2.5.8 3.4.7.5-.1 1.6-.6 1.8-1.3.2-.6.2-1.2.2-1.3-.1-.1-.3-.2-.6-.3z"/></svg>`;
	}

	/**
	 * Telegram connector icon.
	 */
	private telegramIcon(): string {
		return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="12" fill="#2AABEE"/><path fill="#fff" d="M17.8 7.3 15.7 17c-.2.7-.6.9-1.2.6l-3.3-2.4-1.6 1.5c-.2.2-.3.3-.7.3l.2-3.4 6.2-5.6c.3-.2-.1-.4-.4-.2l-7.7 4.8-3.3-1c-.7-.2-.7-.7.2-1l12.9-5c.6-.2 1.1.1.8.7z"/></svg>`;
	}

	/**
	 * Registers CRM SMS/WhatsApp provider so operators can write first from a contact card.
	 */
	async registerMessageServiceSender(domain: string, accessToken: string): Promise<void> {
		const baseUrl = `https://${domain}/rest`;
		const appUrl = this.configService.get<string>("APP_URL");
		const handler = `${appUrl}/webhooks/messageservice`;

		try {
			const listResponse = await axios.post(`${baseUrl}/messageservice.sender.list?auth=${accessToken}`, {});
			if (listResponse.data.error) {
				this.logger.error(`messageservice.sender.list failed: ${listResponse.data.error_description || listResponse.data.error}`);
				return;
			}

			const codes: string[] = Array.isArray(listResponse.data.result) ? listResponse.data.result : [];
			if (codes.includes(MESSAGE_SERVICE_SENDER_CODE)) {
				this.logger.log(`Message service sender ${MESSAGE_SERVICE_SENDER_CODE} already registered for ${domain}`);
				return;
			}

			const addResponse = await axios.post(`${baseUrl}/messageservice.sender.add?auth=${accessToken}`, {
				CODE: MESSAGE_SERVICE_SENDER_CODE,
				TYPE: "SMS",
				HANDLER: handler,
				NAME: {
					ru: "GREEN-API WhatsApp",
					en: "GREEN-API WhatsApp",
				},
				DESCRIPTION: {
					ru: "Исходящие WhatsApp через GREEN-API",
					en: "Outbound WhatsApp via GREEN-API",
				},
			});

			if (addResponse.data.error) {
				this.logger.error(`messageservice.sender.add failed: ${addResponse.data.error_description || addResponse.data.error}`);
				return;
			}

			this.logger.log(`Message service sender ${MESSAGE_SERVICE_SENDER_CODE} registered for ${domain}`);
		} catch (error: any) {
			this.logger.error(`Failed to register message service sender: ${error.message}`, {
				domain,
				status: error.response?.status,
				data: error.response?.data,
			});
		}
	}

	/**
	 * Adds GREEN-API button above CRM timeline and tab next to Wazzup/ChatApp.
	 */
	async registerCrmActivityPlacements(domain: string, accessToken: string): Promise<void> {
		const baseUrl = `https://${domain}/rest`;
		const appUrl = this.configService.get<string>("APP_URL");
		const handler = `${appUrl}/crm/whatsapp`;
		const placements = [
			"CRM_DEAL_DETAIL_ACTIVITY",
			"CRM_CONTACT_DETAIL_ACTIVITY",
			"CRM_LEAD_DETAIL_ACTIVITY",
			"CRM_COMPANY_DETAIL_ACTIVITY",
			"CRM_DEAL_DETAIL_TAB",
			"CRM_CONTACT_DETAIL_TAB",
			"CRM_LEAD_DETAIL_TAB",
			"CRM_COMPANY_DETAIL_TAB",
		];

		for (const placement of placements) {
			try {
				await axios.post(`${baseUrl}/placement.unbind?auth=${accessToken}`, {
					PLACEMENT: placement,
					HANDLER: handler,
				});
			} catch (error: any) {
				this.logger.info(`placement.unbind ${placement}: ${error.response?.data?.error_description || error.message}`);
			}

			try {
				const response = await axios.post(`${baseUrl}/placement.bind?auth=${accessToken}`, {
					PLACEMENT: placement,
					HANDLER: handler,
					TITLE: "GREEN-API",
					LANG_ALL: {
						ru: {TITLE: "GREEN-API"},
						en: {TITLE: "GREEN-API"},
					},
				});
				if (response.data.error) {
					const description = response.data.error_description || response.data.error;
					this.logger.error(`placement.bind ${placement} failed: ${description}`);
					continue;
				}
				this.logger.log(`CRM placement bound: ${placement}`);
			} catch (error: any) {
				this.logger.error(`Failed to bind CRM placement ${placement}: ${error.message}`, {
					domain,
					status: error.response?.status,
					data: error.response?.data,
				});
			}
		}
	}
}
