import { All, Body, Controller, Post, Query, Req, Res } from "@nestjs/common";
import { Request, Response } from "express";
import { GreenApiLogger } from "@green-api/greenapi-integration";
import { Bitrix24Service } from "../bitrix24/bitrix24.service";

@Controller("crm")
export class CrmWhatsappController {
	private readonly logger = GreenApiLogger.getInstance(CrmWhatsappController.name);

	constructor(private readonly bitrix24Service: Bitrix24Service) {}

	/**
	 * Placement handler for CRM timeline button and detail tab.
	 */
	@All("whatsapp")
	async openWidget(
		@Req() req: Request,
		@Res() res: Response,
		@Body() body: Record<string, any>,
		@Query() query: Record<string, string>,
	) {
		res.setHeader("Content-Type", "text/html; charset=utf-8");
		res.setHeader("X-Frame-Options", "ALLOWALL");
		res.setHeader("Content-Security-Policy", "frame-ancestors *");

		if (req.method === "HEAD") {
			return res.status(200).send();
		}

		const placement = String(body?.PLACEMENT || query.PLACEMENT || "");
		const placementOptionsRaw = body?.PLACEMENT_OPTIONS || query.PLACEMENT_OPTIONS || "{}";
		let placementOptions: Record<string, any> = {};
		try {
			placementOptions = typeof placementOptionsRaw === "string"
				? JSON.parse(placementOptionsRaw)
				: placementOptionsRaw;
		} catch {
			placementOptions = {};
		}

		const lang = query.LANG || body?.LANG || "ru";
		const html = this.renderWidgetHtml(placement, placementOptions, lang);
		return res.status(200).send(html);
	}

	/**
	 * Returns GREEN-API lines and CRM phones for the current card.
	 */
	@Post("whatsapp/context")
	async context(
		@Body() body: {
			domain?: string;
			entityTypeId?: number | string;
			entityId?: number | string;
			accessToken?: string;
		},
	) {
		const domain = String(body.domain || "").trim();
		const entityTypeId = Number(body.entityTypeId || 0);
		const entityId = Number(body.entityId || 0);
		const accessToken = String(body.accessToken || "").trim();
		if (!domain || !entityTypeId || !entityId || !accessToken) {
			return {success: false, message: "domain, entityTypeId, entityId and accessToken are required"};
		}

		try {
			const result = await this.bitrix24Service.getCrmChatContext(domain, entityTypeId, entityId, accessToken);
			return {success: true, ...result};
		} catch (error: any) {
			this.logger.error(`CRM chat context failed: ${error.message}`);
			return {success: false, message: error.message || "Context failed"};
		}
	}

	/**
	 * Checks whether a CRM phone is available on the selected GREEN-API line.
	 */
	@Post("whatsapp/check")
	async check(
		@Body() body: {
			domain?: string;
			line?: number | string;
			phone?: string;
			accessToken?: string;
		},
	) {
		const domain = String(body.domain || "").trim();
		const line = Number(body.line || 0);
		const phone = String(body.phone || "").trim();
		const accessToken = String(body.accessToken || "").trim();
		if (!domain || !line || !phone || !accessToken) {
			return {success: false, message: "domain, line, phone and accessToken are required"};
		}

		try {
			const result = await this.bitrix24Service.checkCrmPhoneAvailability(domain, line, phone, accessToken);
			return {success: true, ...result};
		} catch (error: any) {
			this.logger.error(`CRM phone check failed: ${error.message}`);
			return {success: false, message: error.message || "Check failed"};
		}
	}

	/**
	 * Opens an Open Line chat for the CRM phone and binds it to the current entity.
	 */
	@Post("whatsapp/open")
	async open(
		@Body() body: {
			domain?: string;
			line?: number | string;
			phone?: string;
			contactName?: string;
			entityTypeId?: number | string;
			entityId?: number | string;
			accessToken?: string;
		},
	) {
		const domain = String(body.domain || "").trim();
		const line = Number(body.line || 0);
		const phone = String(body.phone || "").trim();
		const contactName = String(body.contactName || "").trim();
		const entityTypeId = Number(body.entityTypeId || 0);
		const entityId = Number(body.entityId || 0);
		const accessToken = String(body.accessToken || "").trim();

		if (!domain || !line || !phone || !entityTypeId || !entityId || !accessToken) {
			return {success: false, message: "domain, line, phone, entityTypeId, entityId and accessToken are required"};
		}

		try {
			const result = await this.bitrix24Service.openCrmChat(
				domain,
				line,
				phone,
				contactName,
				entityTypeId,
				entityId,
				accessToken,
			);
			return {
				success: true,
				chatId: result.chatId,
				sessionId: result.sessionId,
			};
		} catch (error: any) {
			this.logger.error(`CRM chat open failed: ${error.message}`);
			return {success: false, message: error.message || "Open failed"};
		}
	}

	/**
	 * Renders CRM Open Line start widget.
	 */
	private renderWidgetHtml(
		placement: string,
		placementOptions: Record<string, any>,
		lang: string,
	): string {
		const isRu = lang === "ru";
		const t = {
			title: isRu ? "Подключение к открытой линии" : "Connect to Open Line",
			phones: isRu ? "номера телефонов" : "phone numbers",
			loading: isRu ? "Загрузка…" : "Loading…",
			noPhone: isRu ? "Номер телефона в карточке не найден" : "No phone found on this card",
			noLines: isRu ? "Нет подключённых линий GREEN-API" : "No GREEN-API lines connected",
			checking: isRu ? "Проверяю номер…" : "Checking number…",
			opening: isRu ? "Открываю чат…" : "Opening chat…",
			error: isRu ? "Ошибка" : "Error",
			unavailable: isRu ? "Номер недоступен на этой линии" : "Number is unavailable on this line",
		};

		return `<!DOCTYPE html>
<html lang="${isRu ? "ru" : "en"}">
<head>
	<meta charset="UTF-8"/>
	<title>${t.title}</title>
	<script src="//api.bitrix24.com/api/v1/"></script>
	<style>
		body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;margin:0;padding:20px;background:#fff;color:#333}
		h1{font-size:28px;font-weight:400;margin:0 0 20px}
		.line-row{display:flex;align-items:center;gap:12px;margin-bottom:24px}
		.avatar{width:48px;height:48px;border-radius:50%;background:#111;color:#fff;display:flex;align-items:center;justify-content:center;font-size:22px;flex:0 0 48px}
		select{flex:1;border:0;border-bottom:1px solid #c6cdd3;padding:8px 0;font:inherit;background:transparent}
		.name{font-size:28px;margin:0 0 8px}
		.muted{color:#8a8a8a;font-size:13px;margin-bottom:8px}
		.phone-row{display:flex;align-items:center;gap:8px;margin:6px 0 16px;font-size:18px;font-weight:600}
		.icon-btn{width:22px;height:22px;border:0;padding:0;background:transparent;cursor:pointer}
		.icon-btn:disabled{cursor:default;opacity:.35;filter:grayscale(1)}
		.icon-btn svg{width:22px;height:22px;display:block}
		.status{margin-top:12px;font-size:13px}
		.status.err{color:#b91c1c}.status.hint{color:#6b7280}
	</style>
</head>
<body>
	<h1>${t.title}</h1>
	<div id="content">${t.loading}</div>
	<script>
		const serverPlacement = ${JSON.stringify(placement)};
		const placementOptions = ${JSON.stringify(placementOptions)};
		const labels = ${JSON.stringify(t)};
		const waIcon = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="12" fill="#25D366"/><path fill="#fff" d="M17.5 14.4c-.3-.1-1.6-.8-1.8-.9-.2-.1-.4-.1-.6.1-.2.3-.7.9-.8 1-.2.2-.3.2-.6.1-1.6-.8-2.6-1.4-3.7-3.2-.3-.5.3-.4.8-1.5.1-.2 0-.4 0-.5 0-.1-.6-1.4-.8-1.9-.2-.5-.4-.4-.6-.4h-.5c-.2 0-.5.1-.7.3-.3.3-1 1-1 2.4s1 2.8 1.2 3c.1.2 2 3.1 4.9 4.3 1.8.8 2.5.8 3.4.7.5-.1 1.6-.6 1.8-1.3.2-.6.2-1.2.2-1.3-.1-.1-.3-.2-.6-.3z"/></svg>';
		const tgIcon = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="12" fill="#2AABEE"/><path fill="#fff" d="M17.8 7.3 15.7 17c-.2.7-.6.9-1.2.6l-3.3-2.4-1.6 1.5c-.2.2-.3.3-.7.3l.2-3.4 6.2-5.6c.3-.2-.1-.4-.4-.2l-7.7 4.8-3.3-1c-.7-.2-.7-.7.2-1l12.9-5c.6-.2 1.1.1.8.7z"/></svg>';

		function resolveEntity(placementCode, options) {
			const entityId = Number(options.entityId || options.ID || 0);
			if (options.entityTypeId) {
				return {entityTypeId: Number(options.entityTypeId), entityId};
			}
			const code = String(placementCode || '');
			let entityTypeId = 0;
			if (code.indexOf('CRM_LEAD_') === 0) entityTypeId = 1;
			else if (code.indexOf('CRM_DEAL_') === 0) entityTypeId = 2;
			else if (code.indexOf('CRM_CONTACT_') === 0) entityTypeId = 3;
			else if (code.indexOf('CRM_COMPANY_') === 0) entityTypeId = 4;
			return {entityTypeId, entityId};
		}

		async function postJson(url, payload) {
			const response = await fetch(url, {
				method: 'POST',
				headers: {'Content-Type': 'application/json'},
				body: JSON.stringify(payload),
			});
			return response.json();
		}

		function setStatus(text, kind) {
			const el = document.getElementById('status');
			if (!el) return;
			el.className = 'status ' + (kind || '');
			el.textContent = text || '';
		}

		function escapeHtml(value) {
			return String(value || '')
				.replace(/&/g, '&amp;')
				.replace(/</g, '&lt;')
				.replace(/>/g, '&gt;')
				.replace(/"/g, '&quot;');
		}

		function channelIcon(channelType) {
			return channelType === 'telegram' ? tgIcon : waIcon;
		}

		function getOperatorToken() {
			return new Promise((resolve, reject) => {
				const auth = BX24.getAuth();
				if (auth && auth.access_token && Number(auth.expires_in) > Date.now()) {
					resolve(auth.access_token);
					return;
				}
				BX24.refreshAuth((refreshed) => {
					if (!refreshed || !refreshed.access_token) {
						reject(new Error(labels.error));
						return;
					}
					resolve(refreshed.access_token);
				});
			});
		}

		async function checkPhones(domain, line, phones) {
			setStatus(labels.checking, 'hint');
			let checkError = '';
			for (const phone of phones) {
				const btn = document.querySelector('[data-phone="' + phone.value + '"]');
				if (!btn) continue;
				btn.disabled = true;
				const accessToken = await getOperatorToken();
				const result = await postJson('/crm/whatsapp/check', {domain, line, phone: phone.value, accessToken});
				if (!result.success) {
					btn.title = result.message || labels.error;
					checkError = result.message || labels.error;
					continue;
				}
				if (result.available) {
					btn.disabled = false;
					btn.title = '';
				} else {
					btn.title = labels.unavailable;
				}
			}
			if (checkError) {
				setStatus(labels.error + ': ' + checkError, 'err');
				return;
			}
			setStatus('', '');
		}

		function renderWidget(data, domain, entityTypeId, entityId) {
			if (!data.lines.length) {
				document.getElementById('content').innerHTML = '<div class="status err">' + labels.noLines + '</div>';
				return;
			}
			const options = data.lines.map((line) => {
				const channel = line.channelType === 'telegram' ? 'Telegram' : 'WhatsApp';
				return '<option value="' + line.line + '">' + line.line + ' - ' + line.name + ' - ' + channel + '</option>';
			}).join('');
			const phonesHtml = data.phones.length
				? data.phones.map((phone) => {
					return '<div class="phone-row"><span>' + escapeHtml(phone.label || phone.display) + '</span>'
						+ '<button class="icon-btn" type="button" data-phone="' + phone.value + '" data-contact-name="' + escapeHtml(phone.contactName || data.contactName || '') + '" disabled>'
						+ channelIcon(data.lines[0].channelType) + '</button></div>';
				}).join('')
				: '<div class="status hint">' + labels.noPhone + '</div>';

			document.getElementById('content').innerHTML =
				'<div class="line-row"><div class="avatar">●</div><select id="lineSelect">' + options + '</select></div>'
				+ '<div class="name">' + escapeHtml(data.contactName || '') + '</div>'
				+ (data.phones.length ? '<div class="muted">' + labels.phones + '</div>' : '')
				+ phonesHtml
				+ '<div id="status" class="status"></div>';

			const lineSelect = document.getElementById('lineSelect');
			const refreshIcons = async () => {
				try {
					const selected = data.lines.find((line) => String(line.line) === String(lineSelect.value)) || data.lines[0];
					document.querySelectorAll('.icon-btn').forEach((btn) => {
						btn.innerHTML = channelIcon(selected.channelType);
						btn.disabled = true;
					});
					if (data.phones.length) {
						await checkPhones(domain, Number(lineSelect.value), data.phones);
					}
				} catch (e) {
					setStatus(labels.error, 'err');
				}
			};
			lineSelect.onchange = refreshIcons;
			document.querySelectorAll('.icon-btn').forEach((btn) => {
				btn.onclick = async () => {
					if (btn.disabled) return;
					btn.disabled = true;
					setStatus(labels.opening, 'hint');
					try {
						const result = await postJson('/crm/whatsapp/open', {
							domain,
							line: Number(lineSelect.value),
							phone: btn.getAttribute('data-phone'),
							contactName: btn.getAttribute('data-contact-name') || data.contactName,
							entityTypeId,
							entityId,
							accessToken: await getOperatorToken(),
						});
						if (!result.success) {
							setStatus(labels.error + ': ' + (result.message || ''), 'err');
							btn.disabled = false;
							return;
						}
						if (result.chatId && BX24.im && BX24.im.openMessenger) {
							BX24.im.openMessenger('chat' + result.chatId);
						}
						setStatus('', '');
					} catch (e) {
						setStatus(labels.error, 'err');
						btn.disabled = false;
					}
				};
			});
			refreshIcons();
		}

		BX24.init(async () => {
			try {
				const info = BX24.placement.info ? BX24.placement.info() : null;
				const placementCode = (info && info.placement) || serverPlacement || '';
				const options = (info && info.options) || placementOptions || {};
				const domain = BX24.getDomain();
				const accessToken = await getOperatorToken();
				const entity = resolveEntity(placementCode, options);
				const data = await postJson('/crm/whatsapp/context', {
					domain,
					entityTypeId: entity.entityTypeId,
					entityId: entity.entityId,
					accessToken,
				});
				if (!data.success) {
					document.getElementById('content').innerHTML = '<div class="status err">' + labels.error + ': ' + (data.message || '') + '</div>';
					return;
				}
				renderWidget(data, domain, entity.entityTypeId, entity.entityId);
				if (BX24.fitWindow) BX24.fitWindow();
				if (BX24.resizeWindow) BX24.resizeWindow(560, 420);
			} catch (e) {
				document.getElementById('content').innerHTML = '<div class="status err">' + labels.error + '</div>';
			}
		});
	</script>
</body>
</html>`;
	}
}
