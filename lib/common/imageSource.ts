import type { ImageLoader } from "next/image";

const DISCORD_CDN_HOST = "cdn.discordapp.com";
// Discord's CDN returns 400 for sizes outside this range.
const DISCORD_MIN_SIZE = 16;
const DISCORD_MAX_SIZE = 4096;

export function isAnimatedImage(src: string): boolean {
  return src.includes(".gif");
}

function isDiscordCdnUrl(src: string): boolean {
  try {
    return new URL(src).hostname === DISCORD_CDN_HOST;
  } catch {
    return false;
  }
}

/**
 * Has Discord's CDN resize avatars and banners, so the browser loads them
 * straight from Discord and they never go through our server's image optimizer.
 */
export const discordImageLoader: ImageLoader = ({ src, width }) => {
  let size = DISCORD_MIN_SIZE;
  while (size < width && size < DISCORD_MAX_SIZE) size *= 2;
  const url = new URL(src);
  url.searchParams.set("size", String(size));
  return url.toString();
};

/** next/image props that decide who resizes a remote image, if anyone. */
export function imageSourceProps(src: string): {
  loader: ImageLoader | undefined;
  unoptimized: boolean;
} {
  if (isDiscordCdnUrl(src)) {
    return { loader: discordImageLoader, unoptimized: false };
  }
  return { loader: undefined, unoptimized: isAnimatedImage(src) };
}
