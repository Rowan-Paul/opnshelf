import { nowMs } from "@opnshelf/api/time";
import { useEffect, useState } from "react";

/** Current time, refreshed every minute so day labels roll over at midnight. */
export function useNow(): number {
	const [now, setNow] = useState(nowMs);
	useEffect(() => {
		const timer = setInterval(() => setNow(nowMs()), 60_000);
		return () => clearInterval(timer);
	}, []);
	return now;
}
