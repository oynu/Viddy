import OpenAI from 'openai';

export interface SmartMetadata {
  title: string;
  clean_title: string;
  script: string;
  tiktok_caption: string;
  tiktok_hashtags: string;
  tiktok_commentary: string;
  youtube_description: string;
  youtube_tags: string;
}

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for',
  'with', 'by', 'of', 'from', 'up', 'about', 'into', 'over', 'after',
  'how', 'what', 'why', 'when', 'does', 'did', 'is', 'are', 'video',
  'short', 'mp4', 'mov', 'webm', 'this', 'that', 'these', 'those', 'you',
  'your', 'they', 'just', 'have', 'been', 'would', 'could', 'should',
  'there', 'then', 'clip', 'final', 'edit', 'export'
]);

export function cleanTitleFromFilename(raw: string): string {
  const withoutExt = raw.replace(/\.[^/.]+$/, '');
  const withoutId = withoutExt.replace(/^[a-f0-9]{8}_/i, '');
  const spaced = withoutId.replace(/[_\-.]+/g, ' ').trim();
  if (!spaced) return 'Short Video';
  return spaced
    .split(/\s+/)
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function extractKeywords(text: string): string[] {
  const matches = text.toLowerCase().match(/\b[a-z]{3,}\b/g) || [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const w of matches) {
    if (!STOP_WORDS.has(w) && !seen.has(w)) {
      seen.add(w);
      out.push(w);
    }
  }
  return out;
}

/**
 * Normalizes raw hashtag strings into clean, space-separated #tags with no
 * commas, duplicates, or invalid symbols so every platform parses them as real
 * clickable hashtags rather than dead plain text.
 */
export function sanitizeHashtags(raw: string, maxTags = 8): string {
  const tokens = raw.split(/[\s,;|]+/).filter(Boolean);
  const seen = new Set<string>();
  const out: string[] = [];

  for (const tok of tokens) {
    const cleaned = tok.replace(/^#+/, '').replace(/[^\p{L}\p{N}_]/gu, '');
    if (cleaned.length < 2 || /^\d+$/.test(cleaned)) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(`#${cleaned}`);
    if (out.length >= maxTags) break;
  }

  return out.join(' ');
}

export function generateHeuristicMetadata(
  rawTitle: string,
  script?: string,
  prompt?: string
): SmartMetadata {
  const cleanStem = cleanTitleFromFilename(rawTitle);
  const baseTitle = prompt && prompt.trim() ? prompt.trim() : cleanStem;
  const corpus = `${baseTitle} ${script || ''}`;
  const keywords = extractKeywords(corpus);

  let hookTitle: string;
  if (script && script.trim().length > 15) {
    const sentences = script
      .split(/[.!?]+/)
      .map(s => s.trim())
      .filter(s => s.length > 8);
    let first = sentences[0] || baseTitle;
    if (first.length > 65) first = `${first.slice(0, 62)}...`;
    hookTitle = `${first} 🤯`;
  } else {
    const patterns = [
      `${baseTitle} 🤯 (Wait till the end!)`,
      `The Truth Behind: ${baseTitle} 👀`,
      `Why Nobody Talks About: ${baseTitle} ⚡`,
      `${baseTitle} Explained in Seconds 🚀`
    ];
    hookTitle = patterns[baseTitle.length % patterns.length];
  }

  const coreTags = ['#fyp', '#foryou', '#viral', '#trending', '#shorts', '#reels'];
  const topicTags = keywords.slice(0, 6).map(k => `#${k}`);
  const allHashtags = sanitizeHashtags(
    [...coreTags.slice(0, 3), ...topicTags, ...coreTags.slice(3)].join(' '),
    8
  );

  const topKw = keywords[0]
    ? keywords[0].charAt(0).toUpperCase() + keywords[0].slice(1)
    : '';
  const commentOptions = topKw
    ? [
        `💬 Did you know this about ${topKw}, or did that catch you off guard? Drop your take below! 👇`,
        `💬 Be honest — did you expect that ending? What should we cover next? 👇`,
        `💬 What's your take on ${topKw}? Let's debate in the comments! 👇`
      ]
    : [
        `💬 Did you expect that ending? Drop your thoughts below! 👇`
      ];
  const chosenComment = commentOptions[keywords.length % commentOptions.length];

  const brief =
    script && script.trim().length > 20
      ? `${script.trim().slice(0, 140)}${script.trim().length > 140 ? '...' : ''}`
      : '';
  const tiktokCaption = brief
    ? `${hookTitle}\n\n${brief}\n\n${allHashtags}`
    : `${hookTitle}\n\n${allHashtags}`;

  const ytDescTags = sanitizeHashtags(`#Shorts ${allHashtags}`, 5);
  const youtubeDesc = `${ytDescTags}\n\n${hookTitle}${
    script && script !== baseTitle ? `\n\n${script}` : ''
  }`;
  const youtubeTags = Array.from(
    new Set(['shorts', 'viral', 'trending', ...keywords.slice(0, 8)])
  ).join(',');

  return {
    title: hookTitle,
    clean_title: baseTitle,
    script: script || baseTitle,
    tiktok_caption: tiktokCaption,
    tiktok_hashtags: allHashtags,
    tiktok_commentary: chosenComment,
    youtube_description: youtubeDesc,
    youtube_tags: youtubeTags
  };
}

/**
 * Uses Netlify AI Gateway (automatically injected OpenAI SDK credentials on
 * credit-based Netlify plans) to craft high-retention hooks, hashtags, and
 * pinned comments, with instant heuristic fallback when offline/unconfigured.
 */
export async function generateSmartMetadata(
  rawTitle: string,
  script?: string,
  prompt?: string
): Promise<SmartMetadata> {
  const fallback = generateHeuristicMetadata(rawTitle, script, prompt);
  const hasGateway = Boolean(
    Netlify.env.get('OPENAI_BASE_URL') || Netlify.env.get('OPENAI_API_KEY')
  );
  if (!hasGateway) {
    return fallback;
  }

  try {
    // Official SDK with zero args — consumes Netlify AI Gateway injected vars
    const client = new OpenAI();
    const subject = prompt?.trim() || fallback.clean_title;
    const contextText = script && script !== subject ? `\nSpoken script/context: ${script}` : '';

    const completion = await client.chat.completions.create({
      model: 'gpt-4o-mini',
      temperature: 0.8,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content:
            'You are a viral short-form video strategist for TikTok, YouTube Shorts, Instagram Reels, X, LinkedIn, and Bluesky. Return ONLY valid JSON with keys: "title" (punchy hook <= 75 chars, 1-2 emojis), "hashtags" (8-10 space-separated hashtags starting with #), "comment" (engaging pinned discussion prompt <= 140 chars), "youtube_tags" (comma-separated keywords without #).'
        },
        {
          role: 'user',
          content: `Create viral short-form publishing metadata for this video.\nTitle/Filename: ${subject}${contextText}`
        }
      ]
    });

    const content = completion.choices?.[0]?.message?.content;
    if (!content) return fallback;
    const parsed = JSON.parse(content) as {
      title?: string;
      hashtags?: string;
      comment?: string;
      youtube_tags?: string;
    };

    const title = (parsed.title || fallback.title).trim().slice(0, 100);
    const hashtags =
      sanitizeHashtags(parsed.hashtags || '', 8) || fallback.tiktok_hashtags;
    const commentary = (parsed.comment || fallback.tiktok_commentary).trim();
    const ytTags = Array.from(
      new Set(
        (parsed.youtube_tags || fallback.youtube_tags)
          .split(',')
          .map(t => t.replace(/^#+/, '').trim())
          .filter(Boolean)
      )
    )
      .slice(0, 15)
      .join(',');

    const ytDescTags = sanitizeHashtags(`#Shorts ${hashtags}`, 5);

    return {
      title,
      clean_title: fallback.clean_title,
      script: script || fallback.clean_title,
      tiktok_caption: `${title}\n\n${hashtags}`,
      tiktok_hashtags: hashtags,
      tiktok_commentary: commentary,
      youtube_description: `${ytDescTags}\n\n${title}${
        script && script !== fallback.clean_title ? `\n\n${script}` : ''
      }`,
      youtube_tags: ytTags
    };
  } catch {
    return fallback;
  }
}
