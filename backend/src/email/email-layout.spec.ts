import { describe, expect, it } from "vitest";
import {
	confirmationCodeEmail,
	emailButton,
	emailDocument,
} from "./email-layout";

const baseUrl = "https://opnshelf.xyz";

describe("email layout", () => {
	it("keeps the brand and code readable without images", () => {
		const { text, html } = confirmationCodeEmail({
			code: "048213",
			lifetimeMinutes: 10,
			baseUrl,
		});
		expect(html).toContain('src="https://opnshelf.xyz/logo192.png"');
		expect(html).toContain(">Opnshelf</a>");
		expect(html).toContain(">048213</td>");
		for (const body of [text, html]) expect(body).toContain("10 minutes");
	});

	it("gives classic Outlook a fixed width and button padding", () => {
		const html = emailDocument({
			baseUrl,
			heading: "Heading",
			body: "Body",
			footer: "",
		});
		expect(html).toMatch(/<!--\[if mso\]><table[^>]* width="600"/);
		expect(emailButton("Open", baseUrl)).toContain("mso-padding-alt:14px 20px");
	});

	it("escapes text and link values", () => {
		const html = emailDocument({
			baseUrl,
			heading: "<script>",
			body: '"quoted" & <b>',
			footer: "",
		});
		expect(html).not.toContain("<script>");
		expect(html).not.toContain("<b>");
		expect(emailButton("<i>", 'https://x.test/?a="&b')).not.toMatch(/<i>|"&b/);
	});
});
