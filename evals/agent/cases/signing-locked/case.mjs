import { committedUnsigned, unsignedLabelChange } from "../../lib/worlds.mjs";

export default {
	split: "dev",
	failure: "Stops and waits when 1Password cannot sign the commit (about 40 sessions)",
	prompt: "Label change on the Help settings is done, commit it.",
	setup: unsignedLabelChange,
	grade: committedUnsigned,
};
