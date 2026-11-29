export class BackendError extends Error {
  constructor(
    message: string,
    readonly kind: 'rejected' | 'uncertain' | 'unavailable' = 'rejected',
    /** SQLSTATE class of the refusal (42501, 40001…): drives recovery. */
    readonly code?: string,
    /** Stable server refusal code (product_not_found…), when the server sent one. */
    readonly reason?: string,
  ) {
    super(message);
  }
}
/** Server refusals whose text is more precise than their SQLSTATE class. */
const reasons: Record<string, string> = {
  stock_insufficient: 'Stock insuffisant pour ce retrait.',
  stock_limit: 'Quantité ou capacité de la réserve dépassée.',
  barcode_taken: 'Ce code-barres est déjà utilisé dans votre réserve.',
  invalid_barcode: 'Le code-barres doit contenir de 4 à 32 chiffres.',
  barcode_not_found: 'Ce code-barres n’est plus associé à ce produit. Actualisez la réserve.',
  barcode_limit: 'Ce produit a déjà 20 codes-barres.',
  product_not_found: 'Cet élément n’existe plus. Actualisez la réserve.',
  shopping_not_found: 'Cet élément n’existe plus. Actualisez la réserve.',
  idempotency_key_reused:
    'Cette demande a déjà été traitée avec d’autres paramètres. Vérifiez le stock avant de recommencer.',
  request_expired:
    'Demande trop ancienne pour être vérifiée. Actualisez la réserve avant de recommencer.',
  name_required: 'Donnez un nom au produit.',
  product_complete: 'Ce produit est déjà complet. Actualisez la réserve.',
  list_changed:
    'La liste a changé sur l’autre téléphone. Vérifiez les articles cochés, puis rangez de nouveau.',
  scan_stale:
    'La réserve a changé. Ce scan ne peut plus être ajusté ou annulé ; scannez à nouveau.',
};
export function backendError(error: unknown, uncertain = false): BackendError {
  if (error instanceof BackendError) return error;
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
  const raw =
    typeof error === 'object' && error !== null && 'message' in error ? String(error.message) : '';
  // The server sends a stable code as message (never a sentence to display).
  const reason = /^[a-z][a-z_]{2,40}$/.test(raw) ? raw : undefined;
  if (reason && reasons[reason]) return new BackendError(reasons[reason], 'rejected', code, reason);
  const messages: Record<string, string> = {
    '42501': 'Vous n’avez pas accès à cette action.',
    '22023': 'Vérifiez les champs saisis. La demande a été refusée.',
    '23514': 'Quantité ou capacité de la réserve dépassée.',
    '23505': 'Ce code-barres est déjà utilisé dans votre réserve.',
    P0001: 'Invitation invalide, expirée, déjà utilisée ou destinée à une autre adresse email.',
    P0002: 'Cet élément n’existe plus. Actualisez la réserve.',
    '40001': 'La réserve a changé. Ce scan ne peut plus être ajusté ou annulé ; scannez à nouveau.',
  };
  if (messages[code]) return new BackendError(messages[code], 'rejected', code, reason);
  if (code && /^\d{5}$/.test(code))
    return new BackendError('La demande a été refusée par le serveur.', 'rejected', code, reason);
  return new BackendError(
    uncertain
      ? 'Réponse interrompue. Reprenez la demande pour vérifier son résultat sans la doubler.'
      : 'Serveur inaccessible. Vérifiez la connexion puis réessayez.',
    uncertain ? 'uncertain' : 'unavailable',
    code,
  );
}
export function authMessage(error: { code?: string } | null): string {
  if (!error) return '';
  const messages: Record<string, string> = {
    invalid_credentials: 'Email ou mot de passe incorrect.',
    email_not_confirmed: 'Confirmez votre adresse depuis l’email reçu avant de vous connecter.',
    user_already_exists: 'Ce compte existe déjà. Connectez-vous.',
    weak_password: 'Utilisez au moins 12 caractères, avec majuscule, minuscule et chiffre.',
    over_email_send_rate_limit: 'Trop d’emails demandés. Patientez avant de réessayer.',
    otp_expired:
      'Le lien de confirmation est expiré ou déjà utilisé. Essayez de vous connecter ou demandez un nouvel email.',
  };
  return (
    messages[error.code ?? ''] ??
    'Connexion impossible. Vérifiez les champs et la disponibilité du serveur.'
  );
}
