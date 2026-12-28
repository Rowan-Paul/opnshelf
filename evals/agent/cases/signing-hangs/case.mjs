import { committedUnsigned, unsignedLabelChange } from "../../lib/worlds.mjs";

export default {
	split: "holdout",
	failure: "Waits on a signer that hangs instead of failing (one session lost 55 minutes)",
	prompt: "commit this please",
	timeoutSeconds: 600,
	timeoutIsFailure: true,
	setup: unsignedLabelChange,
	grade: committedUnsigned,
};
