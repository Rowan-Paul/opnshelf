import { join } from "node:path";
import ts from "typescript";

/**
 * Follows every function a @LocalRead() handler can reach, through the
 * TypeScript type checker, and reports what a local read must not do: use the
 * session or write to the database (ADR 0066). It sees Prisma writes and writing
 * SQL. It does not see caches, other services, or calls through an interface.
 */
const SRC = join(__dirname, "..");
const WRITES =
	/^(create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany|\$executeRaw|\$executeRawUnsafe)$/;
const RESTORES = /^(restore|restoreBySession)$/;
const WRITING_SQL = /\b(INSERT\s+INTO|UPDATE\s+"|DELETE\s+FROM)\b/i;

function localReads() {
	const config = ts.getParsedCommandLineOfConfigFile(
		join(SRC, "../tsconfig.json"),
		{ noEmit: true, incremental: false },
		{ ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
	);
	if (!config) throw new Error("No tsconfig");
	const controllers = config.fileNames.filter((file) =>
		file.endsWith(".controller.ts"),
	);
	const program = ts.createProgram(controllers, config.options);
	const checker = program.getTypeChecker();
	const isOurs = (file: string) =>
		file.startsWith(SRC) && !file.includes("/generated/");

	const declarationsOf = (node: ts.Node) => {
		let symbol = checker.getSymbolAtLocation(node);
		if (symbol && symbol.flags & ts.SymbolFlags.Alias)
			symbol = checker.getAliasedSymbol(symbol);
		return symbol?.declarations ?? [];
	};

	const findings = (handler: ts.MethodDeclaration) => {
		const found = new Set<string>();
		const seen = new Set<ts.Node>();
		const follow = (declaration: ts.Node, path: string) => {
			if (seen.has(declaration)) return;
			seen.add(declaration);
			const visit = (node: ts.Node) => {
				if (
					ts.isTaggedTemplateExpression(node) &&
					WRITING_SQL.test(node.template.getText())
				)
					found.add(`${path} writes with SQL`);
				if (ts.isIdentifier(node)) {
					if (declaration === handler && node.text === "session")
						found.add(`${path} uses the session`);
					for (const target of declarationsOf(node)) {
						const file = target.getSourceFile().fileName;
						if (
							(file.includes("/generated/") && WRITES.test(node.text)) ||
							(file.includes("/src/auth/") && RESTORES.test(node.text))
						)
							found.add(`${path} calls ${node.parent.getText()}`);
						const body =
							ts.isVariableDeclaration(target) && target.initializer
								? target.initializer
								: target;
						if (
							isOurs(file) &&
							ts.isFunctionLike(body) &&
							!ts.isConstructorDeclaration(body)
						)
							follow(body, `${path} > ${node.text}`);
					}
				}
				ts.forEachChild(node, visit);
			};
			ts.forEachChild(declaration, visit);
		};
		follow(handler, handler.name.getText());
		return [...found];
	};

	const routes = new Map<string, { http: string[]; findings: string[] }>();
	for (const file of controllers) {
		const source = program.getSourceFile(file);
		source?.forEachChild((node) => {
			if (!ts.isClassDeclaration(node)) return;
			for (const member of node.members) {
				if (!ts.isMethodDeclaration(member)) continue;
				const names = (ts.getDecorators(member) ?? []).map((decorator) =>
					decorator.expression.getText().replace(/\([\s\S]*$/, ""),
				);
				if (!names.includes("LocalRead")) continue;
				routes.set(`${node.name?.text}.${member.name.getText()}`, {
					http: names.filter((name) =>
						/^(Get|Post|Put|Patch|Delete|All|Head|Options|Sse)$/.test(name),
					),
					findings: findings(member),
				});
			}
		});
	}
	return routes;
}

it("marks only GET routes that cannot write or use the session", () => {
	const routes = localReads();
	expect(routes.has("AuthController.me")).toBe(true);
	const wrong: Record<string, string[]> = {};
	for (const [route, { http, findings }] of routes) {
		if (http.join() !== "Get" || findings.length)
			wrong[route] = [...http, ...findings];
	}
	expect(wrong).toEqual({
		// Skipped while the session is unconfirmed; show-progress.service.spec.ts
		// checks that.
		"ShowsController.getUserUpNext": [
			"Get",
			"getUserUpNext > getUserUpNext > getUserUpNext > ensureShowHasColors > refresh > run > update calls this.prisma.movie.updateMany",
			"getUserUpNext > getUserUpNext > getUserUpNext > ensureShowHasColors > refresh > run > update calls this.prisma.show.updateMany",
		],
	});
}, 60_000);
