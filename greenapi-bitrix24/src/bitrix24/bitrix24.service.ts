import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import axios, { AxiosInstance } from "axios";
import {
	BaseAdapter,
	IntegrationError,
	NotFoundError,
	Settings,
	StateInstanceWebhook,
	GreenApiLogger, SendResponse, generateRandomToken,
} from "@green-api/greenapi-integration";
import { Bitrix24Transformer } from "./bitrix24.transformer";
import { PrismaService } from "../prisma/prisma.service";
import {
	Bitrix24MessagePayload,
	Bitrix24PlatformMessage,
	ConnectorConfigurationRequest, ConnectorConfigurationResponse,
	WebhookProcessResult,
} from "../types";
import { Bitrix24WebhookDto } from "./dto/bitrix24-webhook.dto";
import type { ChannelType, Instance, InstanceState, User } from "@prisma/client";
import { MESSAGE_SERVICE_SENDER_CODE } from "../oauth/oauth.service";
import {
	channelTypeForConnector,
	connectorIdForChannel,
	crmEntityTypeFromId,
	type GreenApiChannelType,
} from "../greenapi/connectors";

@Injectable()
export class Bitrix24Service extends BaseAdapter<
	Bitrix24WebhookDto,
	Bitrix24PlatformMessage,
	User,
	any
> {
	private readonly logger = GreenApiLogger.getInstance(Bitrix24Service.name);
	private readonly availabilityCache = new Map<string, {available: boolean; chatId: string; expiresAt: number}>();

	constructor(
		protected readonly bitrix24Transformer: Bitrix24Transformer,
		protected readonly prisma: PrismaService,
		private readonly configService: ConfigService,
	) {
		super(bitrix24Transformer, prisma as any);
	}

	private async refreshAccessToken(user: User): Promise<string> {
		if (!user.refreshToken) {
			throw new IntegrationError("No refresh token available", "UNAUTHORIZED");
		}

		try {
			const response = await axios.post(`https://oauth.bitrix.info/oauth/token/`, null, {
				params: {
					grant_type: "refresh_token",
					client_id: this.configService.get<string>("BITRIX24_CLIENT_ID"),
					client_secret: this.configService.get<string>("BITRIX24_CLIENT_SECRET"),
					refresh_token: user.refreshToken,
				},
			});

			const {access_token, refresh_token, expires_in} = response.data;

			const expiresAt = expires_in ? new Date(Date.now() + expires_in * 1000) : undefined;
			await this.prisma.updateUserTokens(
				user.id,
				access_token,
				refresh_token,
				expiresAt,
			);

			this.logger.info(`Token refreshed for portal: ${user.portalDomain}`);
			return access_token;
		} catch (error: any) {
			this.logger.error(`Failed to refresh token for ${user.portalDomain}:`, error.response?.data || error.message);
			throw new IntegrationError("Failed to refresh access token", "UNAUTHORIZED");
		}
	}

	private async callBitrix24Method(
		portalDomain: string,
		method: string,
		params: Record<string, any> = {},
		accessToken?: string,
		retryCount: number = 0,
	): Promise<unknown> {
		const user = await this.prisma.findUser(portalDomain);
		let token = accessToken || user?.accessToken;
		const canRefreshAppToken = !accessToken;

		if (!token) {
			throw new IntegrationError(`No access token for portal ${portalDomain}`, "UNAUTHORIZED");
		}

		try {
			const url = `https://${portalDomain}/rest/${method}?auth=${token}`;
			this.logger.debug(`Calling Bitrix24 method: ${method}`, {url, params});

			const response = await axios.post(url, params);

			if (response.data.error) {
				if (response.data.error === "expired_token" && retryCount === 0 && canRefreshAppToken && user?.refreshToken) {
					this.logger.warn(`Token expired for ${portalDomain}, attempting refresh...`);

					try {
						const newToken = await this.refreshAccessToken(user);
						return this.callBitrix24Method(portalDomain, method, params, newToken, retryCount + 1);
					} catch (refreshError) {
						this.logger.error(`Token refresh failed for ${portalDomain}:`, refreshError);
						throw new IntegrationError("Authentication failed - please reinstall the app", "UNAUTHORIZED");
					}
				}
				throw new IntegrationError(
					`Bitrix24 API Error: ${response.data.error_description || response.data.error}`,
					String(response.data.error),
					response.status,
				);
			}

			return response.data.result;
		} catch (error: any) {
			if (error instanceof IntegrationError) {
				throw error;
			}
			if (error.response?.status === 401 && retryCount === 0 && canRefreshAppToken && user?.refreshToken) {
				this.logger.warn(`HTTP 401 error for ${portalDomain}, attempting token refresh...`);
				try {
					const newToken = await this.refreshAccessToken(user);
					return this.callBitrix24Method(portalDomain, method, params, newToken, retryCount + 1);
				} catch (refreshError) {
					this.logger.error(`Token refresh failed for ${portalDomain}:`, refreshError);
					throw new IntegrationError("Authentication failed - please reinstall the app", "UNAUTHORIZED");
				}
			}

			this.logger.error(`Bitrix24 API call failed: ${method}`, error.response?.data || error.message);
			const bitrixError = error.response?.data?.error;
			throw new IntegrationError(
				`Bitrix24 API call failed: ${error.response?.data?.error_description || error.message}`,
				typeof bitrixError === "string" ? bitrixError : "BITRIX24_API_ERROR",
				error.response?.status || 500,
			);
		}
	}

	/**
	 * Calls a Bitrix24 REST 3.0 method.
	 */
	private async callBitrix24RestV3(
		portalDomain: string,
		method: string,
		params: Record<string, any> = {},
		accessToken?: string,
		retryCount: number = 0,
	): Promise<unknown> {
		const user = await this.prisma.findUser(portalDomain);
		let token = accessToken || user?.accessToken;
		const canRefreshAppToken = !accessToken;

		if (!token) {
			throw new IntegrationError(`No access token for portal ${portalDomain}`, "UNAUTHORIZED");
		}

		try {
			const url = `https://${portalDomain}/rest/api/${method}?auth=${token}`;
			this.logger.debug(`Calling Bitrix24 REST 3.0 method: ${method}`, {url, params});

			const response = await axios.post(url, params);
			const errorPayload = response.data?.error;
			if (errorPayload) {
				const errorCode = typeof errorPayload === "string" ? errorPayload : errorPayload.code;
				const errorMessage = typeof errorPayload === "string"
					? (response.data.error_description || errorPayload)
					: (errorPayload.message || errorCode);
				if (errorCode === "expired_token" && retryCount === 0 && canRefreshAppToken && user?.refreshToken) {
					const newToken = await this.refreshAccessToken(user);
					return this.callBitrix24RestV3(portalDomain, method, params, newToken, retryCount + 1);
				}
				throw new IntegrationError(
					`Bitrix24 API Error: ${errorMessage}`,
					typeof errorCode === "string" ? errorCode : "BITRIX24_API_ERROR",
					response.status,
				);
			}

			return response.data.result;
		} catch (error: any) {
			if (error instanceof IntegrationError) {
				throw error;
			}
			if (error.response?.status === 401 && retryCount === 0 && canRefreshAppToken && user?.refreshToken) {
				try {
					const newToken = await this.refreshAccessToken(user);
					return this.callBitrix24RestV3(portalDomain, method, params, newToken, retryCount + 1);
				} catch (refreshError) {
					this.logger.error(`Token refresh failed for ${portalDomain}:`, refreshError);
					throw new IntegrationError("Authentication failed - please reinstall the app", "UNAUTHORIZED");
				}
			}

			this.logger.error(`Bitrix24 REST 3.0 call failed: ${method}`, error.response?.data || error.message);
			const bitrixError = error.response?.data?.error;
			const bitrixCode = typeof bitrixError === "string" ? bitrixError : bitrixError?.code;
			throw new IntegrationError(
				`Bitrix24 API call failed: ${bitrixError?.message || error.response?.data?.error_description || error.message}`,
				typeof bitrixCode === "string" ? bitrixCode : "BITRIX24_API_ERROR",
				error.response?.status || 500,
			);
		}
	}

	async createPlatformClient(_portalDomain: string): Promise<AxiosInstance> {
		return axios.create();
	}

	async sendToPlatform(message: Bitrix24PlatformMessage, instance: Instance & { user: User }): Promise<void> {
		this.logger.info(`Sending message to Bitrix24 for instance ${instance.idInstance}`);
		this.logger.info("Instance", instance);

		if (!instance.user || !instance.user.portalDomain) {
			throw new IntegrationError("Instance not linked to Bitrix24 portal", "CONFIGURATION_ERROR");
		}

		const line = instance.bitrixLine;
		const connector = connectorIdForChannel(instance.channelType);
		const externalChatId = message.chatId || message.phone;
		const phone = message.phone;

		try {
			const messagePayload: Bitrix24MessagePayload = {
				user: {
					id: externalChatId,
					name: message.senderName || `${instance.channelType === "telegram" ? "Telegram" : "WhatsApp"} ${phone}`,
					phone: phone,
				},
				message: {
					id: message.id,
					date: Math.floor(Date.now() / 1000),
					text: message.message,
				},
				chat: {
					id: externalChatId,
					name: message.senderName || `${instance.channelType === "telegram" ? "Telegram" : "WhatsApp"} ${phone}`,
					url: null,
				},
			};

			if (message.attachments && message.attachments.length > 0) {
				messagePayload.message.files = message.attachments.map(attachment => ({
					url: attachment.url,
					name: attachment.fileName || "attachment",
				}));

				this.logger.info(`Adding ${message.attachments.length} attachment(s) to Bitrix24 message`, {
					files: messagePayload.message.files,
				});
			}

			await this.callBitrix24Method(instance.user.portalDomain, "imconnector.send.messages", {
				CONNECTOR: connector,
				LINE: line,
				MESSAGES: [messagePayload],
			});

			this.logger.info(`Message sent to Bitrix24 for instance ${instance.idInstance}`, {
				hasAttachments: !!(message.attachments && message.attachments.length > 0),
				attachmentCount: message.attachments?.length || 0,
			});
		} catch (error: any) {
			this.logger.error(`Failed to send message to Bitrix24: ${error.message}`);
			throw error;
		}
	}

	async handleStateInstanceWebhook(webhook: StateInstanceWebhook): Promise<void> {
		const idInstance = BigInt(webhook.instanceData.idInstance);
		this.logger.info(`State change for instance ${idInstance}: ${webhook.stateInstance}`);

		try {
			await this.prisma.updateInstanceState(idInstance, this.toPrismaInstanceState(webhook.stateInstance));
		} catch (error: any) {
			this.logger.error(`Failed to update instance state: ${error.message}`);
		}
	}

	async processWebhook(body: Bitrix24WebhookDto): Promise<WebhookProcessResult> {
		if (body.event === "ONAPPINSTALL") {
			return await this.handleAppInstall(body);
		}
		if (body.event === "ONAPPUNINSTALL") {
			return await this.handleAppUninstall(body);
		}
		if (body.event && body.event === "ONIMCONNECTORMESSAGEADD") {
			return await this.handleBitrix24Webhook(body);
		}
		if (body.event && body.event === "ONIMCONNECTORSTATUSDELETE") {
			return await this.handleConnectorStatusDelete(body);
		}
		if (body.event && body.event === "ONIMCONNECTORLINEDELETE") {
			return await this.handleConnectorLineDelete(body);
		}
		if (body.PLACEMENT === "SETTING_CONNECTOR") {
			if (!body.CONNECTOR) {
				throw new Error("CONNECTOR is required");
			}
			const configRequest: ConnectorConfigurationRequest = {
				CONNECTOR: body.CONNECTOR,
			};
			return await this.handleConnectorConfiguration(configRequest);
		}
		if (body.ACTION) {
			return await this.handleConnectorAction(body);
		}

		return await this.handleBitrix24Webhook(body);
	}

	private async handleAppInstall(body: Bitrix24WebhookDto): Promise<WebhookProcessResult> {
		this.logger.info("Handling ONAPPINSTALL event", {
			domain: body.auth?.domain,
			applicationToken: body.auth?.application_token,
		});

		try {
			const domain = body.auth?.domain;
			const applicationToken = body.auth?.application_token;

			if (!domain || !applicationToken) {
				throw new Error("Missing domain or application_token in ONAPPINSTALL event");
			}

			const user = await this.prisma.findUser(domain);
			if (user) {
				await this.prisma.updateUserApplicationToken(domain, applicationToken);
				this.logger.info(`Updated application token for existing portal: ${domain}`);
			} else {
				this.logger.warn(`User not found for ONAPPINSTALL event: ${domain}`);
			}

			return {
				success: true,
				message: "App installation processed successfully",
				data: {
					domain,
					hasApplicationToken: true,
				},
			};

		} catch (error: any) {
			this.logger.error("Failed to handle ONAPPINSTALL event", {
				error: error.message,
				domain: body.auth?.domain,
			});
			return {
				success: false,
				message: `Failed to process app installation: ${error.message}`,
			};
		}
	}

	private async handleAppUninstall(body: Bitrix24WebhookDto): Promise<WebhookProcessResult> {
		this.logger.info("Handling ONAPPUNINSTALL event", {
			domain: body.auth?.domain,
		});

		try {
			const domain = body.auth?.domain;

			if (!domain) {
				throw new Error("Missing domain in ONAPPUNINSTALL event");
			}

			const user = await this.prisma.findUser(domain);
			if (!user) {
				this.logger.warn(`User not found for ONAPPUNINSTALL event: ${domain}`);
				return {
					success: true,
					message: "User was not found (already uninstalled)",
					data: {domain},
				};
			}

			await this.prisma.deleteUser(domain);
			this.logger.info(`Deleted user for portal: ${domain}`);

			return {
				success: true,
				message: "App uninstalled successfully",
				data: {
					domain,
				},
			};
		} catch (error: any) {
			this.logger.error("Failed to handle ONAPPUNINSTALL event", {
				error: error.message,
				domain: body.auth?.domain,
			});
			return {
				success: false,
				message: `Failed to process app uninstallation: ${error.message}`,
			};
		}
	}

	private async handleConnectorStatusDelete(body: Bitrix24WebhookDto): Promise<WebhookProcessResult> {
		this.logger.info("Handling connector status deletion", {
			domain: body.auth?.domain,
			data: body.data,
		});

		try {
			const domain = body.auth?.domain;

			let connector: string | undefined;
			let line: string | number | undefined;

			if (body.data) {
				connector = body.data.connector || body.data.CONNECTOR || body.data?.FIELDS?.CONNECTOR;
				line = body.data.line || body.data.LINE || body.data?.FIELDS?.LINE;
			}

			if (!domain) {
				throw new Error("Domain missing from status delete webhook");
			}

			if (!line) {
				this.logger.warn("No line specified in status delete webhook", {domain, data: body.data});
				return {success: true, message: "No line to process"};
			}

			const instances = await this.prisma.getInstancesByUserId(domain);
			const targetInstance = instances.find(inst => inst.bitrixLine === parseInt(line.toString()));

			if (targetInstance) {
				await this.prisma.removeInstance(targetInstance.idInstance);

				this.logger.info(`Instance deleted for connector status deletion`, {
					domain,
					line,
					connector,
					instanceId: targetInstance.idInstance.toString(),
				});

				return {
					success: true,
					message: "Connector disconnected and instance deleted",
					data: {
						domain,
						line,
						connector,
						deletedInstanceId: targetInstance.idInstance.toString(),
					},
				};
			} else {
				this.logger.info(`No instance found for line ${line} on domain ${domain}`);
				return {
					success: true,
					message: "No instance found for this line",
					data: {domain, line, connector},
				};
			}

		} catch (error: any) {
			this.logger.error("Failed to handle connector status deletion", error);
			return {
				success: false,
				message: `Failed to delete connector: ${error.message}`,
			};
		}
	}

	private async handleConnectorLineDelete(body: Bitrix24WebhookDto): Promise<WebhookProcessResult> {
		this.logger.info("Handling connector line deletion", {
			domain: body.auth?.domain,
			data: body.data,
			rawData: JSON.stringify(body.data),
		});

		try {
			const domain = body.auth?.domain;
			let lineId: string | number | undefined;

			if (body.data) {
				lineId = body.data.LINE ||
					body.data.line ||
					body.data?.FIELDS?.LINE_ID ||
					body.data?.FIELDS?.LINE;

				if (!lineId && (typeof body.data === "string" || typeof body.data === "number")) {
					lineId = body.data;
				}
			}

			if (!domain) {
				throw new Error("Domain missing from line delete webhook");
			}

			if (!lineId) {
				this.logger.warn("No LINE_ID specified in line delete webhook", {
					domain,
					data: body.data,
					dataType: typeof body.data,
					dataKeys: body.data && typeof body.data === "object" ? Object.keys(body.data) : "not object",
				});
				return {success: true, message: "No line ID to process"};
			}

			const lineNumber = parseInt(lineId.toString());

			this.logger.info(`Looking for instances with line ${lineNumber} for domain ${domain}`);

			const instances = await this.prisma.getInstancesByUserId(domain);
			const lineInstances = instances.filter(inst => inst.bitrixLine === lineNumber);

			this.logger.info(`Found ${lineInstances.length} instances for line ${lineNumber}`, {
				allInstances: instances.map(i => ({id: i.idInstance.toString(), line: i.bitrixLine})),
				targetInstances: lineInstances.map(i => ({id: i.idInstance.toString(), line: i.bitrixLine})),
			});

			const deletedInstanceIds: string[] = [];

			for (const instance of lineInstances) {
				await this.prisma.removeInstance(instance.idInstance);
				deletedInstanceIds.push(instance.idInstance.toString());
				this.logger.info(`Deleted instance ${instance.idInstance} for line ${lineNumber}`);
			}

			this.logger.info(`Line deletion completed`, {
				domain,
				lineId: lineNumber,
				deletedCount: deletedInstanceIds.length,
				deletedInstanceIds,
			});

			return {
				success: true,
				message: `Line deleted and ${deletedInstanceIds.length} instance(s) removed`,
				data: {
					domain,
					lineId: lineNumber,
					deletedCount: deletedInstanceIds.length,
					deletedInstanceIds,
				},
			};

		} catch (error: any) {
			this.logger.error("Failed to handle connector line deletion", {
				error: error.message,
				stack: error.stack,
				domain: body.auth?.domain,
				data: body.data,
			});
			return {
				success: false,
				message: `Failed to delete line: ${error.message}`,
			};
		}
	}

	private async handleConnectorAction(body: Bitrix24WebhookDto): Promise<WebhookProcessResult> {
		this.logger.info(`Processing connector action: ${body.ACTION}`, {
			action: body.ACTION,
			domain: body.auth?.domain || "missing",
			hasSettings: !!body.SETTINGS,
			settingsKeys: body.SETTINGS ? Object.keys(body.SETTINGS) : [],
			line: body.LINE,
		});

		switch (body.ACTION) {
			case "CONFIGURATION":
				if (!body.CONNECTOR) {
					throw new Error("CONNECTOR is required");
				}
				const configRequest: ConnectorConfigurationRequest = {
					CONNECTOR: body.CONNECTOR,
				};
				return await this.handleConnectorConfiguration(configRequest);
			case "SAVE":
				this.logger.debug("SAVE action validation", {
					hasAuth: !!body.auth,
					hasDomain: !!body.auth?.domain,
					hasAccessToken: !!body.auth?.access_token,
					hasSettings: !!body.SETTINGS,
					hasInstanceId: !!body.SETTINGS?.instance_id,
					hasApiToken: !!body.SETTINGS?.api_token,
					instanceIdFormat: body.SETTINGS?.instance_id ?
						/^\d{10,12}$/.test(body.SETTINGS.instance_id.toString()) : false,
					apiTokenLength: body.SETTINGS?.api_token?.length || 0,
				});

				return await this.handleConnectorSave(body);
			default:
				this.logger.warn(`Unknown action received: ${body.ACTION}`);
				return {success: false, message: `Unknown action: ${body.ACTION}`};
		}
	}

	async handleConnectorConfiguration(body: ConnectorConfigurationRequest): Promise<ConnectorConfigurationResponse> {
		this.logger.info("Handling connector configuration", body);
		const connector = body.CONNECTOR;
		channelTypeForConnector(connector);

		return {
			success: true,
			message: "Connector configuration retrieved successfully",
			data: {
				name: "GREEN-API Configuration",
				settings: [
					{
						name: "instance_id",
						title: "GREEN-API Instance ID",
						type: "string",
						required: true,
						placeholder: "Enter your Instance ID from console.green-api.com",
					},
					{
						name: "api_token",
						title: "GREEN-API API Token",
						type: "string",
						required: true,
						placeholder: "Enter your API Token from console.green-api.com",
					},
				],
			},
		};
	}

	async handleConnectorSave(body: Bitrix24WebhookDto): Promise<WebhookProcessResult> {
		this.logger.info("Handling connector save", body);

		const domain = body.auth?.domain;
		const settings = body.SETTINGS;
		const line = body.LINE || 0;
		const instanceId = settings?.instance_id;
		const apiToken = settings?.api_token;
		const accessToken = body.auth?.access_token;
		const connector = String(body.CONNECTOR || "");

		this.logger.info(`Configuring connector for line: ${line}`);

		const missingFields: string[] = [];
		if (!domain) missingFields.push("domain");
		if (!instanceId) missingFields.push("instance_id");
		if (!apiToken) missingFields.push("api_token");
		if (!accessToken) missingFields.push("access_token");
		if (!connector) missingFields.push("connector");

		if (missingFields.length > 0) {
			const errorMessage = `Missing required parameters: ${missingFields.join(", ")}`;
			this.logger.error(errorMessage, {
				provided: {
					domain: !!domain,
					instanceId: !!instanceId,
					apiToken: !!apiToken,
					accessToken: !!accessToken,
					line: line,
				},
				body: JSON.stringify(body, null, 2),
			});
			throw new Error(errorMessage);
		}

		if (!/^\d{10,12}$/.test(instanceId!.toString())) {
			throw new Error("Invalid instance ID format. Must be 10-12 digits.");
		}

		if (!apiToken || apiToken.length < 20) {
			throw new Error("Invalid API token format. Token seems too short.");
		}

		try {
			const user = await this.prisma.findUser(domain);
			if (!user) {
				throw new NotFoundError(`User not found for domain: ${domain}. Please reinstall the Bitrix24 app.`);
			}

			const instance = await this.createInstanceForConnector(
				domain,
				BigInt(instanceId!),
				apiToken,
				line,
				connector,
			);

			await this.callBitrix24Method(domain, "imconnector.activate", {
				CONNECTOR: connector,
				LINE: line,
				ACTIVE: true,
			}, accessToken);

			await this.ensureOpenLineCrmEnabled(domain, line);
			await this.updateConnectorLineData(domain, line, accessToken!, connector);
			this.logger.info(`GREEN-API connector configured successfully for ${domain}`);

			return {
				success: true,
				message: "GREEN-API connector configured successfully.",
				data: {
					instanceId: instance.idInstance.toString(),
					line: line,
					domain: domain,
				},
			};

		} catch (error: any) {
			this.logger.error(`Failed to save connector: ${error.message}`, {
				domain,
				instanceId,
				error: error.stack,
			});

			if (error.message.includes("User not found")) {
				throw new Error("Bitrix24 integration not properly installed. Please reinstall the app from Bitrix24 Market.");
			} else if (error.message.includes("GREEN-API validation failed")) {
				throw new Error("Invalid GREEN-API credentials. Please check your Instance ID and API Token.");
			} else if (error.message.includes("BITRIX24_API_ERROR")) {
				throw new Error("Failed to activate connector in Bitrix24. Please try again or contact support.");
			}

			throw error;
		}
	}

	private async updateConnectorLineData(domain: string, line: number, accessToken: string, connector: string): Promise<void> {
		try {
			const appUrl = this.configService.get<string>("APP_URL");
			const channelType = channelTypeForConnector(connector);
			await this.callBitrix24Method(domain, "imconnector.connector.data.set", {
				CONNECTOR: connector,
				LINE: line,
				DATA: {
					id: `${connector}_line_${line}`,
					url: `${appUrl}/webhooks/bitrix24`,
					name: channelType === "telegram" ? "GREEN-API Telegram" : "GREEN-API WhatsApp",
					description: channelType === "telegram"
						? "Telegram integration via GREEN-API"
						: "WhatsApp integration via GREEN-API",
				},
			}, accessToken);

			this.logger.info(`Connector data set successfully for ${domain}, line ${line}`);
		} catch (error: any) {
			this.logger.error(`Failed to update connector status: ${error.message}`);
		}
	}

	private async createInstanceForConnector(
		portalDomain: string,
		idInstance: number | bigint,
		apiTokenInstance: string,
		line: number,
		connector: string,
	): Promise<Instance> {
		this.logger.info(`Creating GREEN-API instance ${idInstance} for portal ${portalDomain}, line ${line}`);
		const expectedChannel = channelTypeForConnector(connector);
		const gaClient = this.createGreenApiClient({idInstance, apiTokenInstance});
		const stateInstance = this.toPrismaInstanceState(
			await gaClient.getStateInstance().then(r => r.stateInstance),
		);
		const channelType = await this.detectChannelType(idInstance, apiTokenInstance);
		if (channelType !== expectedChannel) {
			throw new Error(`This connector accepts ${expectedChannel} instances only`);
		}

		const user = await this.prisma.findUser(portalDomain);
		if (!user) {
			throw new NotFoundError(`User not found for portal ${portalDomain}`);
		}
		const existingInstance = await this.prisma.getInstanceByIdWithUser(idInstance);

		if (existingInstance) {
			if (existingInstance.userId === portalDomain && existingInstance.bitrixLine === line) {
				this.logger.info(`Instance ${idInstance} already configured for this portal and line, updating...`);

				const appBaseUrl = this.configService.get<string>("APP_URL");
				const settings: Settings = {
					webhookUrl: `${appBaseUrl}/webhooks/green-api`,
					webhookUrlToken: generateRandomToken(24),
					incomingWebhook: "yes",
					stateWebhook: "yes",
					incomingCallWebhook: channelType === "whatsapp" ? "yes" : "no",
				};

				const updatedInstance = await this.prisma.updateInstance(idInstance, {
					apiTokenInstance,
					settings,
					channelType,
					stateInstance,
				});

				const client = this.createGreenApiClient({
					idInstance: BigInt(idInstance),
					apiTokenInstance,
					settings,
				});

				try {
					await client.getSettings();
					await client.setSettings(settings);
					this.logger.info(`Successfully updated instance ${idInstance}`);
				} catch (error: any) {
					throw new IntegrationError(`GREEN-API validation failed: ${error.message}`, "INTEGRATION_ERROR");
				}

				return updatedInstance;
			} else {
				const conflictDetails = existingInstance.userId !== portalDomain
					? `different portal (${existingInstance.user.portalDomain})`
					: `different line (line ${existingInstance.bitrixLine})`;

				throw new IntegrationError(
					`Instance ${idInstance} is already being used by ${conflictDetails}. Each GREEN-API instance can only be connected to one Bitrix24 line.`,
					"INSTANCE_ALREADY_IN_USE",
				);
			}
		}

		const instances = await this.prisma.getInstancesByUserId(portalDomain);
		const lineInstance = instances.find(inst => inst.bitrixLine === line);

		if (lineInstance) {
			this.logger.info(`Line ${line} already has instance ${lineInstance.idInstance}, replacing with ${idInstance}`);

			await this.prisma.removeInstance(lineInstance.idInstance);
			this.logger.info(`Removed old instance ${lineInstance.idInstance} from line ${line}`);
		}

		const appBaseUrl = this.configService.get<string>("APP_URL");
		const settings: Settings = {
			webhookUrl: `${appBaseUrl}/webhooks/green-api`,
			webhookUrlToken: generateRandomToken(24),
			incomingWebhook: "yes",
			stateWebhook: "yes",
			incomingCallWebhook: channelType === "whatsapp" ? "yes" : "no",
		};

		try {
			const instanceData = {
				idInstance: BigInt(idInstance),
				apiTokenInstance,
				user: {connect: {id: user.id}},
				settings,
				stateInstance,
				channelType,
				bitrixLine: line,
			};

			const instance = await this.prisma.createInstance(instanceData);

			const client = this.createGreenApiClient({
				idInstance: BigInt(idInstance),
				apiTokenInstance,
				settings,
			});

			try {
				await client.getSettings();
				await client.setSettings(settings);

				this.logger.info(`Successfully created and configured instance ${idInstance} for portal ${portalDomain}`);
			} catch (error: any) {
				await this.prisma.removeInstance(instance.idInstance);
				throw new IntegrationError(`GREEN-API validation failed: ${error.message}`, "INTEGRATION_ERROR");
			}

			return instance;
		} catch (error: any) {
			this.logger.error(`Failed to create instance: ${error.message}`, {
				portalDomain,
				idInstance: idInstance.toString(),
				error: error.stack,
			});
			throw error;
		}
	}

	async handleBitrix24Webhook(webhook: Bitrix24WebhookDto): Promise<WebhookProcessResult> {
		this.logger.info(`Handling Bitrix24 webhook: ${webhook.event}`);

		if (webhook.event?.toUpperCase() === "ONIMCONNECTORMESSAGEADD") {
			this.logger.info("Processing outbound message from Bitrix24", {
				event: webhook.event,
				fields: webhook.data?.FIELDS,
			});

			const domain = webhook.auth.domain;
			const instances = await this.prisma.getInstancesByUserId(domain);

			if (instances.length === 0) {
				this.logger.warn(`No GREEN-API instances found for portal ${domain}`);
				return {success: false, message: "No GREEN-API instances configured"};
			}

			const lineNumber = webhook.data?.LINE ? parseInt(webhook.data.LINE) : 0;
			const targetInstance = instances.find(inst => inst.bitrixLine === lineNumber);

			if (!targetInstance) {
				this.logger.error(`No GREEN-API instance found for line ${lineNumber} on ${domain}`);
				return {success: false, message: `No GREEN-API instance configured for line ${lineNumber}`};
			}

			try {
				if (!webhook.data) {
					throw new Error("Missing webhook data");
				}
				webhook.data.CONNECTOR = connectorIdForChannel(targetInstance.channelType);
				await this.enrichOutboundMessageFiles(domain, webhook);
				const result = await this.handlePlatformWebhook(webhook, targetInstance.idInstance);

				this.logger.info(`Outbound message sent successfully`, {
					instanceId: targetInstance.idInstance,
					domain: domain,
					line: lineNumber,
				});

				await this.sendDeliveryConfirmation(webhook, domain, lineNumber, result as SendResponse);

				return {
					success: true,
					message: "Message sent successfully",
					data: result,
				};

			} catch (error: any) {
				this.logger.error(`Failed to send outbound message: ${error.message}`, {
					instanceId: targetInstance.idInstance,
					domain: domain,
					line: lineNumber,
					error: error.stack,
				});

				return {
					success: false,
					message: `Failed to send message: ${error.message}`,
				};
			}
		}

		this.logger.debug(`Ignoring non-message event: ${webhook.event}`);
		return {success: true, message: "Event processed"};
	}

	/**
	 * Resolves a WhatsApp-safe file name from download headers.
	 */
	private async resolveOutboundFileName(fileId: number, downloadUrl: string): Promise<string> {
		try {
			const head = await axios.head(downloadUrl, {maxRedirects: 5, validateStatus: () => true});
			const disposition = String(head.headers["content-disposition"] || "");
			const matched = disposition.match(/filename\*?=(?:UTF-8''|")?([^\";]+)/i);
			if (matched?.[1]) {
				return decodeURIComponent(matched[1].replace(/"/g, "").trim());
			}
			const contentType = String(head.headers["content-type"] || "");
			if (contentType.includes("jpeg")) return `file_${fileId}.jpg`;
			if (contentType.includes("png")) return `file_${fileId}.png`;
			if (contentType.includes("webp")) return `file_${fileId}.webp`;
			if (contentType.includes("gif")) return `file_${fileId}.gif`;
			if (contentType.includes("pdf")) return `file_${fileId}.pdf`;
		} catch (error: any) {
			this.logger.warn(`Failed to resolve file name for ${fileId}: ${error.message}`);
		}
		return `file_${fileId}`;
	}

	/**
	 * Loads FILE_ID attachments from Bitrix IM when webhook has no message.files links.
	 */
	private async enrichOutboundMessageFiles(domain: string, webhook: Bitrix24WebhookDto): Promise<void> {
		const messages = webhook.data?.MESSAGES;
		if (!messages?.length) {
			return;
		}

		for (const item of messages) {
			const existingFiles = item.message?.files || [];
			const hasDownloadableFile = existingFiles.some((file) => !!(file.link || (file as {url?: string}).url));
			if (hasDownloadableFile) {
				continue;
			}

			const chatId = item.im?.chat_id;
			const messageId = Number(item.im?.message_id || 0);
			if (!chatId || !messageId) {
				continue;
			}

			const dialog = await this.callBitrix24Method(domain, "im.dialog.messages.get", {
				DIALOG_ID: `chat${chatId}`,
				LAST_ID: messageId + 1,
				LIMIT: 1,
			}) as {messages?: Array<{id?: number | string; params?: {FILE_ID?: Array<number | string>}}>};

			const bitrixMessage = (dialog.messages || []).find((message) => Number(message.id) === messageId);
			if (!bitrixMessage) {
				throw new Error(`Bitrix message ${messageId} was not found in chat ${chatId}`);
			}
			const fileIds = (bitrixMessage.params?.FILE_ID || [])
				.map((id) => Number(id))
				.filter((id) => id > 0);

			if (!fileIds.length) {
				continue;
			}

			const resolvedFiles: Array<{name: string; link: string}> = [];
			for (const fileId of fileIds) {
				const download = await this.callBitrix24Method(domain, "im.v2.File.download", {
					dialogId: `chat${chatId}`,
					fileId,
				}) as {downloadUrl?: string};

				if (!download?.downloadUrl) {
					throw new Error(`No downloadUrl for Bitrix file ${fileId}`);
				}

				resolvedFiles.push({
					name: await this.resolveOutboundFileName(fileId, download.downloadUrl),
					link: download.downloadUrl,
				});
			}

			if (!item.message) {
				item.message = {};
			}
			item.message.files = resolvedFiles;
			this.logger.info(`Enriched outbound message with ${resolvedFiles.length} file(s)`, {
				messageId,
				chatId,
				fileIds,
			});
		}
	}

	private async sendDeliveryConfirmation(
		webhook: Bitrix24WebhookDto,
		domain: string,
		line: number,
		greenApiResult: SendResponse,
	): Promise<void> {
		try {
			if (!webhook.data?.MESSAGES || webhook.data.MESSAGES.length === 0) {
				this.logger.warn("No MESSAGES in webhook for delivery confirmation");
				return;
			}

			const originalMessage = webhook.data.MESSAGES[0];

			const externalMessageId = greenApiResult.idMessage;
			const externalChatId = originalMessage.chat?.id || "unknown";

			const connector = webhook.data?.CONNECTOR;
			if (!connector) {
				throw new Error("CONNECTOR is required for delivery confirmation");
			}
			await this.callBitrix24Method(domain, "imconnector.send.status.delivery", {
				CONNECTOR: connector,
				LINE: line,
				MESSAGES: [{
					im: originalMessage.im,
					message: {
						id: [externalMessageId],
						status: "delivered",
					},
					chat: {
						id: externalChatId,
					},
				}],
			});

			this.logger.info("Delivery confirmation sent to Bitrix24", {
				domain,
				line,
				externalMessageId,
				externalChatId,
			});

		} catch (error: any) {
			this.logger.error(`Failed to send delivery confirmation: ${error.message}`, {
				domain,
				line,
				error: error.stack,
			});
		}
	}

	/**
	 * Enables CRM tracker on Open Line so chats appear in deal/contact timeline.
	 */
	async ensureOpenLineCrmEnabled(domain: string, line: number): Promise<void> {
		const config = await this.callBitrix24Method(domain, "imopenlines.config.get", {
			CONFIG_ID: line,
		}) as {CRM?: string; CRM_CREATE?: string};

		if (config?.CRM === "Y" && config?.CRM_CREATE === "none") {
			return;
		}

		await this.callBitrix24Method(domain, "imopenlines.config.update", {
			CONFIG_ID: line,
			PARAMS: {
				CRM: "Y",
				CRM_CREATE: "none",
				CRM_FORWARD: "Y",
				CRM_CHAT_TRACKER: "Y",
			},
		});
		this.logger.info(`Enabled CRM tracker for Open Line ${line} on ${domain}`);
	}

	/**
	 * Returns GREEN-API lines and CRM phones for the chat-start widget.
	 */
	async getCrmChatContext(
		domain: string,
		entityTypeId: number,
		entityId: number,
		accessToken: string,
	): Promise<{
		contactName: string;
		phones: Array<{value: string; label: string; display: string; contactName: string}>;
		lines: Array<{line: number; name: string; channelType: GreenApiChannelType; connector: string}>;
	}> {
		await this.requireBitrixUser(domain, accessToken);
		const user = await this.prisma.findUser(domain);
		if (!user) {
			throw new NotFoundError(`User not found for domain: ${domain}. Please reinstall the Bitrix24 app.`);
		}

		const phones = await this.loadCrmPhones(domain, entityTypeId, entityId, accessToken);
		const instances = (await this.prisma.getInstancesByUserId(domain))
			.filter((instance) => instance.bitrixLine);
		const lines: Array<{line: number; name: string; channelType: GreenApiChannelType; connector: string}> = [];
		for (const instance of instances) {
			const line = Number(instance.bitrixLine);
			const config = await this.callBitrix24Method(domain, "imopenlines.config.get", {
				CONFIG_ID: line,
				WITH_QUEUE: "N",
			}) as {LINE_NAME?: string};
			lines.push({
				line,
				name: config?.LINE_NAME || `Линия ${line}`,
				channelType: instance.channelType,
				connector: connectorIdForChannel(instance.channelType),
			});
		}

		return {
			contactName: phones.contactName,
			phones: phones.items,
			lines,
		};
	}

	/**
	 * Checks whether the phone is available on the selected GREEN-API line.
	 */
	async checkCrmPhoneAvailability(
		domain: string,
		line: number,
		phone: string,
		accessToken: string,
	): Promise<{available: boolean; channelType: GreenApiChannelType; chatId: string}> {
		await this.requireBitrixUser(domain, accessToken);
		const instance = await this.getInstanceForLine(domain, line);
		const digits = phone.replace(/\D/g, "");
		if (!digits) {
			throw new Error("Invalid phone number");
		}

		const resolved = await this.resolveExternalChat(instance, digits);
		return {
			available: resolved.available,
			channelType: instance.channelType,
			chatId: resolved.chatId,
		};
	}

	/**
	 * Opens or creates an Open Line chat and binds it to the current CRM entity.
	 */
	async openCrmChat(
		domain: string,
		line: number,
		phone: string,
		contactName: string,
		entityTypeId: number,
		entityId: number,
		accessToken: string,
	): Promise<{chatId: number; sessionId: number}> {
		if (!entityTypeId || !entityId) {
			throw new Error("entityTypeId and entityId are required");
		}
		if (!accessToken) {
			throw new Error("Bitrix access token is required to open Open Line chat.");
		}
		await this.requireBitrixUser(domain, accessToken);

		const instance = await this.getInstanceForLine(domain, line);
		const digits = phone.replace(/\D/g, "");
		if (!digits) {
			throw new Error("Invalid phone number");
		}

		const resolved = await this.resolveExternalChat(instance, digits);
		if (!resolved.available || !resolved.chatId) {
			throw new Error("Phone is not available on this line");
		}

		const connector = connectorIdForChannel(instance.channelType);
		const displayName = contactName.trim() || digits;

		await this.ensureOpenLineCrmEnabled(domain, line);

		let chatId = await this.findExistingOpenLineChat(
			domain,
			connector,
			line,
			resolved.chatId,
			digits,
			entityTypeId,
			entityId,
			accessToken,
		);
		if (!chatId) {
			chatId = await this.createOpenLineChat(domain, connector, line, resolved.chatId, displayName, digits);
		}

		if (!chatId) {
			throw new Error("Open Line chat was not created");
		}

		try {
			await this.callBitrix24Method(domain, "imopenlines.session.start", {
				CHAT_ID: chatId,
			}, accessToken);
		} catch (error: any) {
			if (error instanceof IntegrationError && (error.code === "UNAUTHORIZED" || error.code === "ACCESS_DENIED")) {
				throw new Error("You do not have permission to open this Open Line chat.");
			}
			throw error;
		}

		const dialog = await this.callBitrix24Method(domain, "imopenlines.dialog.get", {
			CHAT_ID: chatId,
		}, accessToken) as {id?: number; entity_data_1?: string};
		const sessionId = this.sessionIdFromDialog(dialog);
		if (!sessionId) {
			throw new Error("Open Line session id is required to bind chat to CRM");
		}

		await this.bindChatToCrmEntity(domain, chatId, digits, entityTypeId, entityId, accessToken);

		this.logger.info(`CRM chat opened`, {
			domain,
			line,
			chatId,
			sessionId,
			entityTypeId,
			entityId,
			connector,
		});

		return {chatId, sessionId};
	}

	/**
	 * Sends CRM SMS/WhatsApp outbound via GREEN-API and updates messageservice status.
	 */
	async handleMessageServiceSend(body: Record<string, any>): Promise<{success: boolean; message: string}> {
		const messageTo = String(body.message_to || body.MESSAGE_TO || "").trim();
		const messageBody = String(body.message_body || body.MESSAGE_BODY || "").trim();
		const messageId = String(body.message_id || body.MESSAGE_ID || "").trim();
		const domain = String(body.auth?.domain || body.DOMAIN || "").trim();

		if (!messageTo || !messageBody || !messageId) {
			throw new Error("Missing required parameters: message_to, message_body, message_id");
		}
		if (!domain) {
			throw new Error("Missing required parameters: domain");
		}

		const user = await this.prisma.findUser(domain);
		if (!user) {
			throw new NotFoundError(`User not found for domain: ${domain}. Please reinstall the Bitrix24 app.`);
		}

		const instances = await this.prisma.getInstancesByUserId(domain);
		const instance = instances.find((item) => item.stateInstance === "authorized") || instances[0];
		if (!instance) {
			throw new Error("No GREEN-API instance configured. Connect Instance ID in Contact Center first.");
		}

		const chatId = this.phoneToWhatsAppChatId(messageTo);
		const client = this.createGreenApiClient({
			idInstance: instance.idInstance,
			apiTokenInstance: instance.apiTokenInstance,
		});

		try {
			await client.sendMessage({
				chatId,
				message: messageBody,
			});
			this.logger.info(`Message service sent via GREEN-API`, {
				domain,
				chatId,
				messageId,
				idInstance: instance.idInstance.toString(),
			});
			await this.updateMessageServiceStatus(domain, messageId, "delivered");
			return {success: true, message: "Message sent"};
		} catch (error: any) {
			this.logger.error(`Message service send failed: ${error.message}`, {
				domain,
				chatId,
				messageId,
			});
			await this.updateMessageServiceStatus(domain, messageId, "failed");
			throw error;
		}
	}

	/**
	 * Best-effort delivery status update for CRM messageservice.
	 */
	private async updateMessageServiceStatus(
		domain: string,
		messageId: string,
		status: "delivered" | "failed",
	): Promise<void> {
		try {
			await this.callBitrix24Method(domain, "messageservice.message.status.update", {
				CODE: MESSAGE_SERVICE_SENDER_CODE,
				MESSAGE_ID: messageId,
				STATUS: status,
			});
		} catch (statusError: any) {
			this.logger.error(`Failed to update message status to ${status}: ${statusError.message}`);
		}
	}

	/**
	 * Normalizes a phone number to GREEN-API private chatId.
	 */
	private phoneToWhatsAppChatId(phone: string): string {
		const digits = phone.replace(/\D/g, "");
		if (!digits) {
			throw new Error("Invalid phone number");
		}
		return `${digits}@c.us`;
	}

	/**
	 * Maps GREEN-API state string to Prisma enum.
	 */
	private toPrismaInstanceState(state: string): InstanceState {
		const allowed: InstanceState[] = [
			"notAuthorized",
			"authorized",
			"yellowCard",
			"blocked",
			"starting",
			"pendingPassword",
			"suspended",
		];
		if (!allowed.includes(state as InstanceState)) {
			throw new Error(`Unsupported GREEN-API instance state: ${state}`);
		}
		return state as InstanceState;
	}

	/**
	 * Detects WhatsApp or Telegram from GREEN-API getSettings.
	 */
	private async detectChannelType(idInstance: number | bigint, apiTokenInstance: string): Promise<ChannelType> {
		const settings = await this.callGreenApi(idInstance, apiTokenInstance, "getSettings", "get") as {typeInstance?: string};
		return settings?.typeInstance === "telegram" ? "telegram" : "whatsapp";
	}

	/**
	 * Calls GREEN-API HTTP endpoint used by both WhatsApp and Telegram instances.
	 */
	private async callGreenApi(
		idInstance: number | bigint,
		apiTokenInstance: string,
		method: string,
		httpMethod: "get" | "post",
		body?: Record<string, unknown>,
	): Promise<any> {
		const url = `https://api.green-api.com/waInstance${idInstance}/${method}/${apiTokenInstance}`;
		const response = httpMethod === "get"
			? await axios.get(url)
			: await axios.post(url, body || {});
		return response.data;
	}

	/**
	 * Loads the GREEN-API instance bound to a Bitrix line.
	 */
	private async getInstanceForLine(domain: string, line: number): Promise<Instance> {
		const user = await this.prisma.findUser(domain);
		if (!user) {
			throw new NotFoundError(`User not found for domain: ${domain}. Please reinstall the Bitrix24 app.`);
		}
		const instances = await this.prisma.getInstancesByUserId(domain);
		const instance = instances.find((item) => item.bitrixLine === line);
		if (!instance) {
			throw new Error(`No GREEN-API instance configured for line ${line}`);
		}
		return instance;
	}

	/**
	 * Resolves messenger availability and external chat id for a phone.
	 */
	private async resolveExternalChat(
		instance: Instance,
		digits: string,
	): Promise<{available: boolean; chatId: string}> {
		const cacheKey = `${instance.idInstance}:${digits}`;
		const cached = this.availabilityCache.get(cacheKey);
		if (cached && cached.expiresAt > Date.now()) {
			return {available: cached.available, chatId: cached.chatId};
		}

		let available = false;
		let chatId = "";
		if (instance.channelType === "telegram") {
			const result = await this.callGreenApi(
				instance.idInstance,
				instance.apiTokenInstance,
				"checkAccount",
				"post",
				{phoneNumber: Number(digits)},
			) as {exist?: boolean; chatId?: string; status?: boolean; reason?: string};
			if (result?.status === false) {
				throw new Error(result.reason || "Telegram account check failed");
			}
			available = result?.exist === true && !!result.chatId;
			chatId = available ? String(result.chatId) : "";
		} else {
			const client = this.createGreenApiClient({
				idInstance: instance.idInstance,
				apiTokenInstance: instance.apiTokenInstance,
			});
			const result = await client.checkWhatsapp({phoneNumber: Number(digits)});
			available = result.existsWhatsapp === true;
			chatId = available ? digits : "";
		}

		this.availabilityCache.set(cacheKey, {
			available,
			chatId,
			expiresAt: Date.now() + 60 * 60 * 1000,
		});
		return {available, chatId};
	}

	/**
	 * Loads CRM phones for lead, deal, contact or company.
	 */
	private async loadCrmPhones(
		domain: string,
		entityTypeId: number,
		entityId: number,
		accessToken: string,
	): Promise<{contactName: string; items: Array<{value: string; label: string; display: string; contactName: string}>}> {
		const items: Array<{value: string; label: string; display: string; contactName: string}> = [];
		const pushPhones = (list: unknown, ownerName: string) => {
			if (!Array.isArray(list)) {
				return;
			}
			for (const item of list) {
				const raw = String((item as {value?: string})?.value || "");
				const digits = raw.replace(/\D/g, "");
				if (!digits) {
					continue;
				}
				items.push({
					value: digits,
					label: ownerName ? `${ownerName} — ${raw}` : raw,
					display: raw,
					contactName: ownerName,
				});
			}
		};

		if (entityTypeId === 3) {
			const contact = await this.getCrmItem(domain, "crm.contact.get", entityId, ["id", "name", "lastName", "phone"], accessToken) as {
				name?: string;
				lastName?: string;
				phone?: unknown;
			};
			const contactName = [contact.name, contact.lastName].filter(Boolean).join(" ");
			pushPhones(contact.phone, contactName);
			return {
				contactName,
				items: this.uniquePhones(items),
			};
		}
		if (entityTypeId === 1) {
			const lead = await this.getCrmItem(domain, "crm.lead.get", entityId, ["id", "name", "lastName", "title", "phone"], accessToken) as {
				name?: string;
				lastName?: string;
				title?: string;
				phone?: unknown;
			};
			const contactName = [lead.name, lead.lastName].filter(Boolean).join(" ") || lead.title || "";
			pushPhones(lead.phone, contactName);
			return {
				contactName,
				items: this.uniquePhones(items),
			};
		}
		if (entityTypeId === 4) {
			const company = await this.getCrmItem(domain, "crm.company.get", entityId, ["id", "title", "phone"], accessToken) as {
				title?: string;
				phone?: unknown;
			};
			const contactName = company.title || "";
			pushPhones(company.phone, contactName);
			return {
				contactName,
				items: this.uniquePhones(items),
			};
		}
		if (entityTypeId === 2) {
			const deal = await this.getCrmItem(domain, "crm.deal.get", entityId, ["id", "title", "contactsId"], accessToken) as {
				title?: string;
				contactsId?: number[];
			};
			const contactIds = Array.isArray(deal.contactsId) ? deal.contactsId.filter(Boolean) : [];
			let contactName = "";
			for (const contactId of contactIds) {
				const contact = await this.getCrmItem(domain, "crm.contact.get", contactId, ["id", "name", "lastName", "phone"], accessToken) as {
					name?: string;
					lastName?: string;
					phone?: unknown;
				};
				const name = [contact.name, contact.lastName].filter(Boolean).join(" ") || `#${contactId}`;
				if (!contactName) {
					contactName = name;
				}
				pushPhones(contact.phone, name);
			}
			return {
				contactName: deal.title || contactName,
				items: this.uniquePhones(items),
			};
		}

		throw new Error(`Unsupported CRM entity type: ${entityTypeId}`);
	}

	/**
	 * Deduplicates phones by digits.
	 */
	private uniquePhones(
		items: Array<{value: string; label: string; display: string; contactName: string}>,
	): Array<{value: string; label: string; display: string; contactName: string}> {
		const seen = new Set<string>();
		return items.filter((item) => {
			if (seen.has(item.value)) {
				return false;
			}
			seen.add(item.value);
			return true;
		});
	}

	/**
	 * Extracts Open Line session id from dialog payload.
	 */
	private sessionIdFromDialog(dialog: {entity_data_1?: string}): number {
		const parts = String(dialog?.entity_data_1 || "").split("|");
		return Number(parts[5] || 0);
	}

	/**
	 * Validates the operator access token and returns the Bitrix user id.
	 */
	private async requireBitrixUser(domain: string, accessToken: string): Promise<number> {
		if (!accessToken) {
			throw new Error("Bitrix access token is required");
		}
		const profile = await this.callBitrix24Method(domain, "profile", {}, accessToken) as {ID?: string | number} | unknown[];
		if (Array.isArray(profile)) {
			throw new Error("Bitrix access token is invalid");
		}
		const userId = Number(profile?.ID || 0);
		if (!userId) {
			throw new Error("Bitrix access token is invalid");
		}
		return userId;
	}

	/**
	 * Loads a CRM item via REST 3.0.
	 */
	private async getCrmItem(
		domain: string,
		method: string,
		id: number,
		select: string[],
		accessToken: string,
	): Promise<Record<string, unknown>> {
		const result = await this.callBitrix24RestV3(domain, method, {id, select}, accessToken) as {item?: Record<string, unknown>};
		if (!result?.item) {
			throw new Error(`CRM item ${id} was not found`);
		}
		return result.item;
	}

	/**
	 * Lists CRM item ids of one type.
	 */
	private async listCrmItemIds(
		domain: string,
		method: string,
		filter: Array<[string, string, string | number]>,
		accessToken: string,
	): Promise<number[]> {
		const ids: number[] = [];
		let offset = 0;
		const limit = 50;
		while (true) {
			const result = await this.callBitrix24RestV3(domain, method, {
				filter,
				select: ["id"],
				pagination: {limit, offset},
			}, accessToken) as {items?: Array<{id?: number}>};
			const page = result?.items || [];
			for (const item of page) {
				const id = Number(item.id || 0);
				if (id) {
					ids.push(id);
				}
			}
			if (page.length < limit) {
				break;
			}
			offset += limit;
		}
		return ids;
	}

	/**
	 * Collects CRM cards that can already hold the Open Line chat for this phone.
	 */
	private async collectCrmChatOwners(
		domain: string,
		digits: string,
		entityTypeId: number,
		entityId: number,
		accessToken: string,
	): Promise<Array<{entityTypeId: number; entityId: number}>> {
		const owners: Array<{entityTypeId: number; entityId: number}> = [];
		const seen = new Set<string>();
		const addOwner = (ownerTypeId: number, ownerId: number) => {
			if (!ownerTypeId || !ownerId) {
				return;
			}
			const key = `${ownerTypeId}:${ownerId}`;
			if (seen.has(key)) {
				return;
			}
			seen.add(key);
			owners.push({entityTypeId: ownerTypeId, entityId: ownerId});
		};

		addOwner(entityTypeId, entityId);
		if (entityTypeId === 2) {
			const deal = await this.getCrmItem(domain, "crm.deal.get", entityId, ["contactsId"], accessToken) as {contactsId?: number[]};
			for (const contactId of deal.contactsId || []) {
				addOwner(3, Number(contactId));
			}
		}

		const found = await this.findCrmIdsByPhone(domain, digits, accessToken);
		for (const contactId of found.contacts) {
			addOwner(3, contactId);
			const dealIds = await this.listCrmItemIds(domain, "crm.deal.list", [["contactsId", "=", contactId]], accessToken);
			for (const dealId of dealIds) {
				addOwner(2, dealId);
			}
		}
		for (const companyId of found.companies) {
			addOwner(4, companyId);
		}
		if (entityTypeId === 1) {
			for (const leadId of found.leads) {
				addOwner(1, leadId);
			}
		}

		return owners;
	}

	/**
	 * Finds CRM leads, contacts and companies that contain the phone.
	 */
	private async findCrmIdsByPhone(
		domain: string,
		digits: string,
		accessToken: string,
	): Promise<{leads: number[]; contacts: number[]; companies: number[]}> {
		const result = await this.callBitrix24Method(domain, "crm.duplicate.findbycomm", {
			type: "PHONE",
			values: [digits],
		}, accessToken) as [] | {LEAD?: Array<number | string>; CONTACT?: Array<number | string>; COMPANY?: Array<number | string>};

		if (Array.isArray(result)) {
			return {leads: [], contacts: [], companies: []};
		}

		const toIds = (values?: Array<number | string>) => (values || [])
			.map((value) => Number(value))
			.filter((value) => value > 0);

		return {
			leads: toIds(result.LEAD),
			contacts: toIds(result.CONTACT),
			companies: toIds(result.COMPANY),
		};
	}

	/**
	 * Checks whether an Open Line USER_CODE belongs to this connector chat.
	 */
	private matchesOpenLineChat(userCode: string, connector: string, line: number, externalChatId: string): boolean {
		const parts = String(userCode || "").split("|");
		const chatPart = parts[2] || "";
		return parts[0] === connector
			&& parts[1] === String(line)
			&& (chatPart === externalChatId || chatPart.startsWith(`${externalChatId}-`));
	}

	/**
	 * Finds an existing Open Line chat for the connector phone on related CRM cards.
	 */
	private async findExistingOpenLineChat(
		domain: string,
		connector: string,
		line: number,
		externalChatId: string,
		digits: string,
		entityTypeId: number,
		entityId: number,
		accessToken: string,
	): Promise<number> {
		const owners = await this.collectCrmChatOwners(domain, digits, entityTypeId, entityId, accessToken);
		const matches: Array<{chatId: number; entityTypeId: number; entityId: number}> = [];

		for (const owner of owners) {
			const chats = await this.listCrmOpenLineChats(domain, owner.entityTypeId, owner.entityId, accessToken);
			for (const chat of chats) {
				if (!chat.chatId) {
					continue;
				}
				const dialog = await this.callBitrix24Method(domain, "imopenlines.dialog.get", {
					CHAT_ID: chat.chatId,
				}) as {id?: number; entity_id?: string};
				if (!this.matchesOpenLineChat(String(dialog?.entity_id || ""), connector, line, externalChatId)) {
					continue;
				}
				matches.push({
					chatId: chat.chatId,
					entityTypeId: owner.entityTypeId,
					entityId: owner.entityId,
				});
			}
		}

		const currentMatches = matches.filter((match) => match.entityTypeId === entityTypeId && match.entityId === entityId);
		const pool = currentMatches.length ? currentMatches : matches;
		return pool.reduce((best, match) => match.chatId > best ? match.chatId : best, 0);
	}

	/**
	 * Creates an Open Line chat and removes the temporary connector message.
	 */
	private async createOpenLineChat(
		domain: string,
		connector: string,
		line: number,
		externalChatId: string,
		displayName: string,
		digits: string,
	): Promise<number> {
		const messageId = `crm-open-${Date.now()}`;
		const payload = {
			user: {
				id: externalChatId,
				name: displayName,
				phone: `+${digits}`,
			},
			message: {
				id: messageId,
				date: Math.floor(Date.now() / 1000),
				text: messageId,
			},
			chat: {
				id: externalChatId,
				name: displayName,
			},
		};
		const created = await this.callBitrix24Method(domain, "imconnector.send.messages", {
			CONNECTOR: connector,
			LINE: line,
			MESSAGES: [payload],
		}) as {
			DATA?: {RESULT?: Array<{session?: {CHAT_ID?: string | number}}>};
		};
		const chatId = Number(created?.DATA?.RESULT?.[0]?.session?.CHAT_ID || 0);
		if (!chatId) {
			throw new Error("Open Line chat was not created");
		}

		const deleted = await this.callBitrix24Method(domain, "imconnector.delete.messages", {
			CONNECTOR: connector,
			LINE: line,
			MESSAGES: [{
				user: {id: externalChatId},
				message: {id: messageId},
				chat: {id: externalChatId},
			}],
		}) as {SUCCESS?: boolean; DATA?: {RESULT?: Array<{SUCCESS?: boolean}>}};
		const deleteOk = deleted?.SUCCESS === true
			&& (deleted.DATA?.RESULT || []).every((item) => item.SUCCESS !== false);
		if (!deleteOk) {
			throw new Error("Temporary Open Line message was not deleted");
		}

		return chatId;
	}

	/**
	 * Lists Open Line chats bound to one CRM entity.
	 */
	private async listCrmOpenLineChats(
		domain: string,
		entityTypeId: number,
		entityId: number,
		accessToken: string,
	): Promise<Array<{id: number; chatId: number; sessionId: number | null}>> {
		const method = `crm.${crmEntityTypeFromId(entityTypeId)}.activity.openline.list`;
		const items: Array<{id: number; chatId: number; sessionId: number | null}> = [];
		let offset = 0;
		const limit = 50;
		while (true) {
			const result = await this.callBitrix24RestV3(domain, method, {
				filter: [["ownerId", "=", entityId]],
				select: ["id", "chatId", "sessionId"],
				pagination: {limit, offset},
			}, accessToken) as {items?: Array<{id?: number; chatId?: number | null; sessionId?: number | null}>};
			const page = result?.items || [];
			for (const item of page) {
				const chatId = item.chatId == null ? null : Number(item.chatId);
				if (!chatId) {
					continue;
				}
				items.push({
					id: Number(item.id || 0),
					chatId,
					sessionId: item.sessionId == null ? null : Number(item.sessionId),
				});
			}
			if (page.length < limit) {
				break;
			}
			offset += limit;
		}
		return items;
	}

	/**
	 * Binds Open Line chat to the current CRM card.
	 */
	private async bindChatToCrmEntity(
		domain: string,
		chatId: number,
		digits: string,
		entityTypeId: number,
		entityId: number,
		accessToken: string,
	): Promise<void> {
		const currentChats = await this.listCrmOpenLineChats(domain, entityTypeId, entityId, accessToken);
		if (currentChats.some((chat) => chat.chatId === chatId)) {
			return;
		}

		const owners = await this.collectCrmChatOwners(domain, digits, entityTypeId, entityId, accessToken);
		let activityId = 0;
		for (const owner of owners) {
			const chats = owner.entityTypeId === entityTypeId && owner.entityId === entityId
				? currentChats
				: await this.listCrmOpenLineChats(domain, owner.entityTypeId, owner.entityId, accessToken);
			const matched = chats.find((chat) => chat.chatId === chatId && chat.id);
			if (matched) {
				activityId = matched.id;
				break;
			}
		}
		if (!activityId) {
			throw new Error("Open Line CRM activity was not created");
		}

		await this.callBitrix24RestV3(domain, "crm.activity.binding.bind", {
			activityId,
			parent: {
				entityTypeId,
				entityId,
			},
		}, accessToken);

		const verified = await this.listCrmOpenLineChats(domain, entityTypeId, entityId, accessToken);
		if (!verified.some((chat) => chat.chatId === chatId)) {
			throw new Error("Open Line chat is not bound to current CRM entity");
		}
	}
}