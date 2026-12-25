import { timeoutManager } from "@tanstack/react-query";
import { configure } from "@testing-library/react";
import { vi } from "vitest";

// The default is one second. A lazy import alone can take longer when several
// checkouts test at once, and the test then fails without a bug.
configure({ asyncUtilTimeout: 10_000 });

// Some queries poll within those ten seconds, which would hide a missing
// refresh. So queries only poll when a test controls the clock.
timeoutManager.setTimeoutProvider<ReturnType<typeof setInterval> | number>({
	setTimeout: (callback, delay) => setTimeout(callback, delay),
	clearTimeout: (id) => clearTimeout(id),
	setInterval: (callback, delay) =>
		vi.isFakeTimers() ? setInterval(callback, delay) : 0,
	clearInterval: (id) => clearInterval(id),
});
