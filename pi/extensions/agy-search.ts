import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export default function agySearch(pi: ExtensionAPI) {
	pi.registerTool({
		name: "agy_search",
		label: "agy_search",
		description:
			"Search the web using Google Search grounding via Antigravity CLI (Google Pro subscription). Preferred default for factual lookups, docs, and research; returns concise grounded findings with source URLs.",
		parameters: Type.Object({
			query: Type.String({ description: "The search query or research question." }),
			domain: Type.Optional(Type.String({ description: "Optional domain to prioritize (e.g. 'nodejs.org')." })),
		}),
		async execute(_toolCallId, params, signal) {
			const domainHint = params.domain ? ` Prioritize results from domain: ${params.domain}.` : "";
			const prompt =
				`Use search_web to research: ${params.query}.${domainHint} ` +
				`Return a concise, factual summary grounded in primary sources with bare source URLs. Do not include an English check.`;

			try {
				const { stdout } = await execFileAsync(
					"agy",
					[
						"--model",
						"gemini-4-hydrogen-low",
						"--disable-slash-commands",
						"--print-timeout",
						"45s",
						`-p=${prompt}`,
					],
					{ signal, maxBuffer: 2 * 1024 * 1024 }
				);
				const cleaned = stdout
					.replace(/^English check: clean\.\s*\n*/i, "")
					.trim();
				return {
					content: [{ type: "text", text: cleaned || "No results returned." }],
					details: { provider: "agy-google-grounding" },
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					content: [{ type: "text", text: `agy_search failed (${message}). Fall back to web_search.` }],
					isError: true,
					details: { provider: "agy-google-grounding" },
				};
			}
		},
	});
}
