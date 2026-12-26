import { globSync } from "node:fs";
import { join } from "node:path";
import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA } from "@nestjs/common/constants";
import { LOCAL_READ } from "./local-read";

it("only marks GET routes that leave the session alone as local reads", async () => {
	const root = join(__dirname, "..");
	const marked: string[] = [];
	const wrong: string[] = [];
	for (const file of globSync("**/*.controller.ts", { cwd: root })) {
		const exports: Record<string, unknown> = await import(join(root, file));
		for (const controller of Object.values(exports)) {
			if (typeof controller !== "function" || !controller.prototype) continue;
			for (const name of Object.getOwnPropertyNames(controller.prototype)) {
				const handler = controller.prototype[name];
				if (typeof handler !== "function") continue;
				if (!Reflect.getMetadata(LOCAL_READ, handler)) continue;
				const route = `${controller.name}.${name}`;
				marked.push(route);
				if (
					Reflect.getMetadata(METHOD_METADATA, handler) !== RequestMethod.GET ||
					/\.session\b/.test(handler.toString())
				)
					wrong.push(route);
			}
		}
	}
	expect(marked).toContain("AuthController.me");
	expect(wrong).toEqual([]);
});
