import { afterEach, expect, it, vi } from "vitest";
import { mockEnvironment } from "../../test/env";
import { EmailNotSentError, EmailService } from "./email.service";

const message = { to: "alice@example.com", subject: "Hi", text: "Hi" };
const configured = { CLOUDFLARE_API_TOKEN: "t", CLOUDFLARE_ACCOUNT_ID: "a" };
afterEach(() => vi.unstubAllGlobals());

it.each([
	[429, true],
	[503, false],
])("HTTP %i is a certain non-send: %s", async (status, certain) => {
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => new Response(null, { status })),
	);
	const error = await new EmailService(mockEnvironment(configured))
		.sendNotification(message)
		.catch((reason: unknown) => reason);
	expect(error).toBeInstanceOf(Error);
	expect(error instanceof EmailNotSentError).toBe(certain);
});

it("treats missing configuration as a certain non-send", async () => {
	await expect(
		new EmailService(mockEnvironment()).sendNotification(message),
	).rejects.toBeInstanceOf(EmailNotSentError);
});
