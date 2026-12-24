/** Speech recognition spells the name in several ways. Claude itself decides whether it was really spoken to. */
export const CLAUDE_NAME = /(^|[^א-ת])[והלבש]?(קלוד|קלאוד|קלווד|קלוּד)(?![א-ת])|\bclaude\b|\bcloud\b/i;
