export type IncomingLink = { confirmation?: string; error?: string };
export function parseLink(hash: string): IncomingLink {
  if (!hash || hash === '#stock') return {};
  const confirmation = /^#confirm=([a-zA-Z0-9_-]{20,256})$/.exec(hash);
  if (confirmation) return { confirmation: confirmation[1] };
  // Link invitations were retired in phase 1 of the redesign: an old link is just invalid.
  if (/^#(invite|confirm|error)/.test(hash))
    return {
      error: 'Ce lien est invalide ou expiré. Rouvrez le lien complet ou demandez-en un nouveau.',
    };
  return {};
}
export function consumeLink(
  location: Pick<Location, 'hash' | 'pathname' | 'search'>,
  history: Pick<History, 'replaceState'>,
): IncomingLink {
  const result = parseLink(location.hash);
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  return result;
}
