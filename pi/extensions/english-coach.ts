import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const DIRECTIVE = `English coach: before answering, review the user's English message and open with a plain-text "English check" block (<17 lines, no emojis/symbols).
- Flag only mistakes that would sound wrong spoken aloud: grammar, articles, prepositions, word choice, Spanish false friends, and unnatural phrasing (top priority). Ignore typing slips, missing apostrophes/caps/punctuation, and lowercase "i".
- Max 3 issues (fewer if fewer exist; never pad). Per issue: quote wrong fragment, corrected form, 1-line reusable pattern explanation.
- After issues: 2 short example sentences reusing the pattern, a "Natural version:" full native rewrite, and a "Spanish:" line with full orthography.
- If no real issues survive: output only "English check: clean."`;

const REMINDER = `English coach: apply the English check rules from earlier to the user's message above.`;

const SPANISH_ACCENTS = /[áéíóúñü¿¡]/i;
const SPANISH_WORDS =
	/\b(que|qué|para|por|como|cómo|pero|con|sin|una|uno|esto|esta|este|son|está|están|hacer|hace|hacelo|necesitamos|decime|explicame|quiero|puedo|podemos|cuando|cuándo|donde|dónde|porque|tengo|tiene|creame|entonces|ahora|conviene|borrar|sobre|desde|hasta|tambien|también|mejor|menos|más)\b/gi;

function isSpanish(prompt: string): boolean {
	if (SPANISH_ACCENTS.test(prompt)) return true;
	const matches = prompt.match(SPANISH_WORDS);
	return (matches?.length ?? 0) >= 2;
}

function isGradable(prompt: string): boolean {
	if (prompt.startsWith("/") || prompt.startsWith("!")) return false;
	if (prompt.includes("```")) return false;
	if (prompt.length > 1500) return false;
	if (prompt.trim().split(/\s+/).length < 3) return false;
	if (isSpanish(prompt)) return false;
	return true;
}

export default function englishCoach(pi: ExtensionAPI) {
	let rulesInjected = false;

	pi.on("session_start", async () => {
		rulesInjected = false;
	});

	pi.on("before_agent_start", async (event) => {
		if (event.messageType !== "user" || !event.prompt || !isGradable(event.prompt)) return;
		const content = rulesInjected ? REMINDER : DIRECTIVE;
		rulesInjected = true;
		return { message: { customType: "english-coach", content, display: false } };
	});
}
