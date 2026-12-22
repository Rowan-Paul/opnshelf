import { buildMessage, isDateString, ValidateBy } from "class-validator";
import { parseInstant } from "./time";

/**
 * A request date the time module can read. `IsDateString` alone also accepts
 * `2026-02-30` and `2026-01`, which would throw past validation.
 */
export const IsTimestamp = (): PropertyDecorator =>
	ValidateBy({
		name: "isTimestamp",
		validator: {
			validate: (value) =>
				isDateString(value, { strict: true }) &&
				parseInstant(value) !== undefined,
			defaultMessage: buildMessage(
				(eachPrefix) =>
					`${eachPrefix}$property must be a valid ISO 8601 date string`,
			),
		},
	});
