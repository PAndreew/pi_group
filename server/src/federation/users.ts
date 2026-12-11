import { randomUUID } from "node:crypto";
import { save, store, type User } from "../store.js";
import { tenantOf } from "../tenants.js";

/** Shadow users and principal mapping (P7). */
export function principalOfUser(user: User): string {
	if (user.origin === "remote" && user.homeServer && user.remoteName) return `@${user.remoteName}@${user.homeServer}`;
	return `usr:${user.id}`;
}

/** The local user behind a principal, when known. */
export function userOfPrincipal(principal: string): User | undefined {
	if (principal.startsWith("usr:")) return store.userById(principal.slice(4));
	if (principal.startsWith("@")) {
		const at = principal.lastIndexOf("@");
		const name = principal.slice(1, at);
		const domain = principal.slice(at + 1);
		return store.data.users.find((u) => u.origin === "remote" && u.remoteName === name && u.homeServer === domain);
	}
	return undefined;
}

/** Local user id behind a principal (shadow id for remote people). */
export function userIdOfPrincipal(principal: string): string | undefined {
	return userOfPrincipal(principal)?.id;
}

/** Ensure a shadow user for a person on another server; returns the local record. */
export function ensureShadowUser(remoteName: string, domain: string, profile: { avatar?: string } = {}): User {
	const id = `fed:${remoteName}@${domain}`;
	let user = store.userById(id);
	if (!user) {
		user = {
			id, username: `${remoteName}@${domain}`, passwordHash: "", role: "member",
			origin: "remote", homeServer: domain, remoteName, avatar: profile.avatar,
			createdAt: new Date().toISOString(),
		};
		store.data.users.push(user);
		save();
	} else if (profile.avatar && !user.avatar) {
		user.avatar = profile.avatar;
		save();
	}
	return user;
}

/** Add a shadow user to a tenant's members (needed for access checks on the host). */
export function addShadowToTenant(userId: string, tenantId: string): void {
	const tenant = tenantOf(tenantId);
	if (tenant && !tenant.memberIds.includes(userId)) {
		tenant.memberIds.push(userId);
		save();
	}
}

/** Principal for an agent id on a server domain. */
export function agentPrincipal(agentId: string, domain?: string): string {
	return domain ? `${agentId}@${domain}` : agentId;
}

/** A fresh id for a local record. */
export function newLocalId(): string {
	return randomUUID();
}
