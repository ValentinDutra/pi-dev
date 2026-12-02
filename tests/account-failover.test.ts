import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	findSonnetModel,
	isAvailable,
	modelFamily,
	parseLimitScope,
	parseReset,
	selectBestTarget,
} from "../pi/extensions/account-failover.ts";

describe("modelFamily", () => {
	it("maps claude model ids to opus, sonnet, haiku, or other", () => {
		const cases = [
			["claude-opus-5-5", "opus"],
			["claude-fable-5-2", "opus"],
			["claude-mythos-5-1", "opus"],
			["claude-sonnet-5-5", "sonnet"],
			["claude-haiku-5-5", "haiku"],
			["gpt-5", "other"],
			[undefined, "other"],
		] as const;

		for (const [modelId, expected] of cases) {
			assert.equal(modelFamily(modelId), expected, `modelFamily(${String(modelId)})`);
		}
	});
});

describe("parseLimitScope", () => {
	it("classifies account-wide limit types and generic messages as all", () => {
		const messages = [
			"Claude quota exceeded — rate limit (five_hour) — resets 5:50:00 PM: You've hit your limit · resets 5:50pm",
			"Claude quota exceeded — rate limit (seven_day) — resets 5:00:00 AM: You've hit your limit · resets Dec 4, 5am",
			"Claude quota exceeded — rate limit (seven_day_overage_included) — resets 5:00:00 PM: You've hit your limit",
			"Claude quota exceeded — rate limit (overage) — resets 5:00:00 PM: You're out of extra usage",
			"You've hit your limit · resets 5pm",
		];

		for (const message of messages) {
			assert.equal(parseLimitScope(message, "claude-opus-5-5"), "all", message);
		}
	});

	it("classifies model-specific limit types and model mentions to their family", () => {
		const cases = [
			["Claude quota exceeded — rate limit (seven_day_opus) — resets 5:00:00 AM: You've hit your limit", "opus"],
			["Claude quota exceeded — rate limit (seven_day_fable) — resets 5:00:00 AM: You've hit your limit", "opus"],
			["Claude quota exceeded — rate limit (seven_day_sonnet) — resets 5:00:00 AM: You've hit your limit", "sonnet"],
			["Claude quota exceeded — rate limit (seven_day_haiku) — resets 5:00:00 AM: You've hit your limit", "haiku"],
			["You've hit your Opus limit · resets Dec 4, 5am", "opus"],
			["You've reached your Fable usage limit · resets Dec 4, 5am", "opus"],
			["You've hit your Sonnet limit · resets 5pm", "sonnet"],
			["You've hit your Haiku limit · resets 5pm", "haiku"],
		] as const;

		for (const [message, expected] of cases) {
			assert.equal(parseLimitScope(message), expected, message);
		}
	});

	it("falls back to currentModelId family only for unrecognized seven_day_* or model-limit types", () => {
		assert.equal(
			parseLimitScope("Claude quota exceeded — rate limit (seven_day_preview) — resets 5:00:00 AM: limit reached", "claude-opus-5-5"),
			"opus",
		);
		assert.equal(
			parseLimitScope("Claude quota exceeded — rate limit (seven_day_preview) — resets 5:00:00 AM: limit reached", "gpt-5"),
			"all",
		);
	});
});

describe("parseReset", () => {
	it("parses time-of-day resets with 60s buffer and next-day rollover", () => {
		const nowAfternoon = new Date(2026, 11, 2, 14, 0, 0).getTime();
		assert.equal(
			parseReset("Claude quota exceeded — rate limit (five_hour) — resets 5:50:00 PM: You've hit your limit", nowAfternoon),
			new Date(2026, 11, 2, 17, 50, 0).getTime() + 60_000,
		);

		const nowEvening = new Date(2026, 11, 2, 18, 0, 0).getTime();
		assert.equal(
			parseReset("You've hit your limit · resets 5pm", nowEvening),
			new Date(2026, 11, 3, 17, 0, 0).getTime() + 60_000,
		);
	});

	it("parses explicit month-day resets and prefers them over time-only prefix", () => {
		const now = new Date(2026, 11, 2, 14, 0, 0).getTime();
		assert.equal(
			parseReset(
				"Claude quota exceeded — rate limit (seven_day_fable) — resets 5:00:00 AM: You've hit your limit · resets Dec 4, 5am",
				now,
			),
			new Date(2026, 11, 4, 5, 0, 0).getTime() + 60_000,
		);

		const dec30 = new Date(2026, 11, 30, 14, 0, 0).getTime();
		assert.equal(
			parseReset("You've hit your Opus limit · resets Jan 2, 5:30pm", dec30),
			new Date(2027, 0, 2, 17, 30, 0).getTime() + 60_000,
		);
	});

	it("falls back to 30m cooldown when no reset time is found", () => {
		const now = new Date(2026, 11, 2, 14, 0, 0).getTime();
		assert.equal(parseReset("Claude quota exceeded — rate limit", now), now + 30 * 60_000);
	});
});

describe("isAvailable", () => {
	it("treats account-wide limits as blocking all families until expiry", () => {
		const now = 1_000_000;
		const state = { limitedUntil: { team: now + 5000 } };
		assert.equal(isAvailable(state, "team", "opus", now), false);
		assert.equal(isAvailable(state, "team", "sonnet", now), false);
		assert.equal(isAvailable(state, "team", "other", now), false);
		assert.equal(isAvailable(state, "team", "opus", now + 5000), true);
	});

	it("treats family-specific limits as blocking only that family", () => {
		const now = 1_000_000;
		const state = { limitedUntil: { "team:opus": now + 5000 } };
		assert.equal(isAvailable(state, "team", "opus", now), false);
		assert.equal(isAvailable(state, "team", "sonnet", now), true);
		assert.equal(isAvailable(state, "team", "haiku", now), true);
	});
});

describe("selectBestTarget", () => {
	const order = ["team", "personal"] as const;

	it("prefers same-family failover on another account before downgrading to sonnet", () => {
		const now = 1_000_000;
		const state = { limitedUntil: { "team:opus": now + 5000 } };
		assert.deepEqual(selectBestTarget(state, order, "opus", now, "team"), {
			account: "personal",
			family: "opus",
			downgradeToSonnet: false,
		});
	});

	it("falls back to sonnet on first account with general quota when no account has opus", () => {
		const now = 1_000_000;
		const bothOpusLimited = {
			limitedUntil: { "team:opus": now + 5000, "personal:opus": now + 5000 },
		};
		assert.deepEqual(selectBestTarget(bothOpusLimited, order, "opus", now, "team"), {
			account: "team",
			family: "sonnet",
			downgradeToSonnet: true,
		});

		const teamAllPersonalOpus = {
			limitedUntil: { team: now + 5000, "personal:opus": now + 5000 },
		};
		assert.deepEqual(selectBestTarget(teamAllPersonalOpus, order, "opus", now, "personal"), {
			account: "personal",
			family: "sonnet",
			downgradeToSonnet: true,
		});
	});

	it("returns null instead of downgrading below sonnet when desired family is exhausted", () => {
		const now = 1_000_000;
		const sonnetExhausted = {
			limitedUntil: { "team:sonnet": now + 5000, personal: now + 5000 },
		};
		assert.equal(selectBestTarget(sonnetExhausted, order, "sonnet", now, "team"), null);

		const allExhausted = {
			limitedUntil: { team: now + 5000, personal: now + 5000 },
		};
		assert.equal(selectBestTarget(allExhausted, order, "opus", now), null);
	});

	it("selects first recovered account for opus restore once opus limit expires", () => {
		const now = 1_000_000;
		const state = { limitedUntil: { "team:opus": now - 1, "personal:opus": now + 5000 } };
		assert.deepEqual(selectBestTarget(state, order, "opus", now), {
			account: "team",
			family: "opus",
			downgradeToSonnet: false,
		});
	});
});

describe("findSonnetModel", () => {
	it("prefers newest known sonnet model id on the same provider", () => {
		const models = [
			{ provider: "claude-bridge", id: "claude-sonnet-4-5" },
			{ provider: "claude-bridge", id: "claude-sonnet-5-5" },
			{ provider: "anthropic", id: "claude-sonnet-5-5" },
		];
		const found = findSonnetModel(
			"claude-bridge",
			(provider, id) => models.find((model) => model.provider === provider && model.id === id),
		);
		assert.deepEqual(found, { provider: "claude-bridge", id: "claude-sonnet-5-5" });
	});

	it("falls back to getAll on the same provider when preferred ids are absent", () => {
		const models = [
			{ provider: "anthropic", id: "claude-sonnet-6" },
			{ provider: "claude-bridge", id: "claude-sonnet-3-7" },
			{ provider: "claude-bridge", id: "claude-sonnet-6" },
			{ provider: "claude-bridge", id: "claude-opus-5-5" },
		];
		const found = findSonnetModel(
			"claude-bridge",
			() => undefined,
			() => models,
		);
		assert.deepEqual(found, { provider: "claude-bridge", id: "claude-sonnet-6" });
		assert.equal(findSonnetModel("openai", () => undefined, () => models), undefined);
	});
});
