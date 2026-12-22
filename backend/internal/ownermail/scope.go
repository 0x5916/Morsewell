package ownermail

import "morsewell/internal/models"

// ScopeSQL evaluates an active grant aliased as consent. Only migrated
// grants depend on history. Missing evidence authorizes no delivery.
const ScopeSQL = `CASE
WHEN consent.source IN ('password_registration','google_registration','settings') THEN consent.topic
WHEN consent.source = 'migration' AND consent.topic = 'service' THEN (
	SELECT CASE WHEN count(DISTINCT h.topic) = 2 THEN 'service'
	            ELSE coalesce(min(h.topic), 'none') END
	FROM email_consent_history h
	WHERE h.user_id = consent.user_id AND h.email = consent.email
	  AND h.source = 'legacy' AND h.end_reason = 'migration' AND h.topic IN ('support','product')
) ELSE 'none' END`

// EligibleScopes maps an owner message classification to the grants that
// permit it. Neither legacy message topics nor unknown topics are sendable.
func EligibleScopes(topic string) []string {
	switch topic {
	case models.EmailService, models.EmailLearning:
		return []string{topic}
	case "service_support":
		return []string{models.EmailService, "support"}
	case "service_product":
		return []string{models.EmailService, "product"}
	default:
		return nil
	}
}
