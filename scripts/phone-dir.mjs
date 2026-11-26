// Where the phone recipe keeps its local authority, server certificate and recipe accounts:
// outside the repository (default ~/.sacre-bleu-recette, or SACRE_BLEU_RECETTE). Never in Git.
import { homedir } from 'node:os';
import { join, relative, resolve, isAbsolute } from 'node:path';

export function phoneDir(env = process.env, repository = process.cwd()) {
  const dir = resolve(env.SACRE_BLEU_RECETTE || join(homedir(), '.sacre-bleu-recette'));
  const inside = relative(resolve(repository), dir);
  if (!inside || (!inside.startsWith('..') && !isAbsolute(inside)))
    throw new Error('Le dossier de recette doit être hors du dépôt (clé privée de l’autorité).');
  return dir;
}
