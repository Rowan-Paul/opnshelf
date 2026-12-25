/**
 * Shared shell for every email the backend sends.
 *
 * Email clients are not browsers. Classic Outlook lays out with Word, so it
 * ignores max-width and padding on links and does not inherit fonts into
 * tables. Gmail and Yahoo can drop the body element or a style block they
 * cannot parse. Layout therefore uses tables with inline styles, and the style
 * blocks only add dark colours.
 */
const FONT = "font-family:Arial,Helvetica,sans-serif";

export function escapeHtml(value: string): string {
	return value.replace(
		/[&<>"']/g,
		(character) =>
			({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
				character
			] ?? character,
	);
}

/** Classic Outlook ignores link padding, so the cell carries it there. */
export function emailButton(label: string, url: string): string {
	return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0"><tr><td class="email-button" bgcolor="#f3bc00" style="background-color:#f3bc00;border-radius:8px;mso-padding-alt:14px 20px"><a href="${escapeHtml(url)}" class="email-button" style="display:inline-block;padding:14px 20px;border-radius:8px;${FONT};font-size:16px;line-height:20px;font-weight:bold;color:#3f2e00;text-decoration:none">${escapeHtml(label)}</a></td></tr></table>`;
}

/** The code stays one unbroken string, so it can be selected and autofilled. */
function emailCode(code: string): string {
	return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0"><tr><td align="center" class="email-code" bgcolor="#fef3c7" style="padding:20px 12px;background-color:#fef3c7;border-radius:8px;font-family:'Courier New',Courier,monospace;font-size:36px;line-height:44px;font-weight:bold;letter-spacing:6px;color:#3f2e00">${escapeHtml(code)}</td></tr></table>`;
}

/** `content` and `footer` are trusted HTML; every other value is escaped here. */
export function emailDocument(input: {
	baseUrl: string;
	heading: string;
	body: string;
	eyebrow?: string;
	content?: string;
	footer: string;
}): string {
	const absolute = (path: string) =>
		escapeHtml(new URL(path, input.baseUrl).toString());
	const heading = escapeHtml(input.heading);
	const body = escapeHtml(input.body);
	return `<!doctype html><html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="format-detection" content="telephone=no,date=no,address=no,email=no,url=no"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${heading}</title><!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><style>table{border-collapse:collapse}td,p,a,h1,h2,strong{font-family:Arial,sans-serif}</style><![endif]--><style>:root{color-scheme:light dark;supported-color-schemes:light dark}</style><style>@media (prefers-color-scheme:dark){.email-canvas{background-color:#020617!important;color:#f8fafc!important}.email-panel{background-color:#0f172a!important;color:#f8fafc!important}.email-text{color:#f8fafc!important}.email-muted{color:#cbd5e1!important}.email-link{color:#f3bc00!important}.email-divider{border-color:#334155!important}.email-button,.email-code{background-color:#f3bc00!important;color:#3f2e00!important}}</style></head><body class="email-canvas" style="margin:0;padding:0;background-color:#f8fafc;color:#0f172a;${FONT}"><div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${body}</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="email-canvas" bgcolor="#f8fafc" style="background-color:#f8fafc"><tr><td align="center" style="padding:24px 12px"><!--[if mso]><table role="presentation" width="600" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]--><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="email-panel" bgcolor="#ffffff" style="width:100%;max-width:600px;table-layout:fixed;background-color:#ffffff;border-radius:16px"><tr><td align="left" class="email-text" style="padding:32px 24px;${FONT};font-size:16px;line-height:1.6;color:#0f172a;overflow-wrap:anywhere;word-break:break-word"><table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 28px"><tr><td valign="middle" style="padding-right:12px"><img src="${absolute("/logo192.png")}" alt="" width="48" height="48" style="display:block;border:0;border-radius:10px"></td><td valign="middle"><a href="${absolute("/")}" class="email-text" style="${FONT};font-size:22px;line-height:28px;font-weight:bold;color:#0f172a;text-decoration:none">Opnshelf</a></td></tr></table>${input.eyebrow ? `<p class="email-muted" style="margin:0 0 12px;font-size:13px;line-height:1.6;color:#475569">${escapeHtml(input.eyebrow)}</p>` : ""}<h1 class="email-text" style="margin:0 0 12px;font-size:30px;line-height:1.2;color:#0f172a">${heading}</h1><p class="email-muted" style="margin:0 0 16px;font-size:16px;line-height:1.6;color:#475569">${body}</p>${input.content ?? ""}<p class="email-muted" style="margin:28px 0 0;font-size:12px;line-height:1.6;color:#475569">${input.footer}</p></td></tr></table><!--[if mso]></td></tr></table><![endif]--></td></tr></table></body></html>`;
}

export function confirmationCodeEmail(input: {
	code: string;
	lifetimeMinutes: number;
	baseUrl: string;
}): { text: string; html: string } {
	const expiry = `It expires in ${input.lifetimeMinutes} minutes.`;
	const ignore = "If you did not request this, ignore this message.";
	return {
		text: `Your Opnshelf notification code is ${input.code}. ${expiry} ${ignore}`,
		html: emailDocument({
			baseUrl: input.baseUrl,
			heading: "Confirm your email",
			body: `Enter this code in Opnshelf to receive notifications at this address. ${expiry}`,
			content: emailCode(input.code),
			footer: ignore,
		}),
	};
}
