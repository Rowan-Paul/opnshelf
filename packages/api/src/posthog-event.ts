import { nameExceptionIssue } from "./exception-issue-name";

type Properties = Record<string, unknown>;

const SDK_PAGE_ADDRESS_KEY =
	/^\$(session_entry_|initial_|prev_pageview_)?(current_url|url|pathname|referrer)$/;

function withoutAddresses(
	source: Properties,
	isAddress: (key: string) => boolean,
): Properties {
	return Object.fromEntries(
		Object.entries(source).flatMap(([key, value]) => {
			if (isAddress(key)) return [];
			if (key.startsWith("$web_vitals_") || key === "attribution")
				return [[key, isRecord(value) ? withoutAddresses(value, isMetricAddress) : value]];
			if ((key === "$set" || key === "$set_once") && isRecord(value))
				return [[key, withoutAddresses(value, isAddressKey)]];
			return [[key, value]];
		}),
	);
}

const isAddressKey = (key: string) => SDK_PAGE_ADDRESS_KEY.test(key);
const isMetricAddress = (key: string) =>
	isAddressKey(key) || key === "url" || key === "navigationURL";

function isRecord(value: unknown): value is Properties {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function preparePostHogEvent<
	T extends {
		event: string;
		properties?: Properties;
		$set?: Properties;
		$set_once?: Properties;
	} | null,
>(event: T): T | null {
	if (event?.event === "$$client_ingestion_warning") return null;
	if (event) {
		const isPageview = event.event === "$pageview";
		if (event.properties)
			event.properties = withoutAddresses(
				event.properties,
				(key) =>
					isAddressKey(key) &&
					!(isPageview && (key === "$current_url" || key === "$pathname")),
			);
		if (event.$set) event.$set = withoutAddresses(event.$set, isAddressKey);
		if (event.$set_once)
			event.$set_once = withoutAddresses(event.$set_once, isAddressKey);
	}
	if (event?.event === "$exception" && event.properties) {
		const { http_status, $exception_list } = event.properties;
		if (http_status === 429 || http_status === "429") return null;
		// React may wrap a rate-limit failure in a rendering error. Inspect the
		// full cause chain, not just the outer exception or the issue title.
		if (Array.isArray($exception_list) && $exception_list.some(isRateLimit))
			return null;
	}
	return nameExceptionIssue(event);
}

function isRateLimit(exception: unknown): boolean {
	if (typeof exception !== "object" || exception === null) return false;
	if ("type" in exception && exception.type === "ThrottlerException")
		return true;
	return (
		"value" in exception &&
		typeof exception.value === "string" &&
		/^(?:ThrottlerException:\s*)?Too Many Requests$/i.test(
			exception.value.trim(),
		)
	);
}
