import {
	type CallHandler,
	ConflictException,
	type ExecutionContext,
	Injectable,
	type NestInterceptor,
	SetMetadata,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { defer, lastValueFrom } from "rxjs";
import type { AuthenticatedRequest } from "../auth/types";
import { PrismaService } from "../prisma/prisma.service";

const ALLOWED = "allowedDuringAccountDeletion";
/** For routes an account being deleted may still use: they write no records. */
export const AllowedDuringAccountDeletion = () => SetMetadata(ALLOWED, true);

export class AccountDeletingError extends ConflictException {
	constructor() {
		super("Account deletion is in progress.");
	}
}

/**
 * Keeps an account's own Opnshelf writes and its deletion apart (ADR 0064).
 *
 * A write registers before it looks for a deletion job. So once a job exists, a
 * write has either seen it and stopped, or is registered here and the job waits
 * for it. Registration is per process: a second backend process, as during a
 * deploy, is covered only by the job's final check of the repository.
 */
@Injectable()
export class AccountWriteGate {
	private readonly writes = new Map<string, number>();

	constructor(private readonly prisma: PrismaService) {}

	/** Refuses the write while the account is being deleted. */
	async run<T>(did: string, write: () => Promise<T>): Promise<T> {
		this.writes.set(did, (this.writes.get(did) ?? 0) + 1);
		try {
			const deletion = await this.prisma.backgroundJob.findFirst({
				where: {
					userDid: did,
					type: "account_deletion",
					status: { in: ["queued", "running", "waiting_retry"] },
				},
				select: { id: true },
			});
			if (deletion) throw new AccountDeletingError();
			return await write();
		} finally {
			const left = (this.writes.get(did) ?? 1) - 1;
			if (left) this.writes.set(did, left);
			else this.writes.delete(did);
		}
	}

	hasWrites(did: string): boolean {
		return this.writes.has(did);
	}
}

/** Puts every authenticated request that can change something behind the gate.
 * It waits for the handler, not the connection: a handler keeps writing after
 * its client has gone. */
@Injectable()
export class AccountWriteInterceptor implements NestInterceptor {
	constructor(
		private readonly gate: AccountWriteGate,
		private readonly reflector: Reflector,
	) {}

	intercept(context: ExecutionContext, next: CallHandler) {
		const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
		const did = request.user?.did;
		if (
			!did ||
			["GET", "HEAD", "OPTIONS"].includes(request.method) ||
			this.reflector.get<boolean>(ALLOWED, context.getHandler())
		)
			return next.handle();
		return defer(() =>
			this.gate.run(did, () =>
				lastValueFrom(next.handle(), { defaultValue: undefined }),
			),
		);
	}
}
