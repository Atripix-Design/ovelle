// These queries share the same alias for the invitation's occurrence and offer.
export const portalSlotJoin = `JOIN volunteer_occurrences o ON o.organization_id=i.organization_id AND o.id=i.occurrence_id
  JOIN volunteer_role_requirements r ON r.organization_id=i.organization_id AND r.occurrence_id=i.occurrence_id AND r.role_id=i.role_id`
export const portalReplacementJoins = `LEFT JOIN volunteer_replacement_links link ON link.invitation_id=i.id
  LEFT JOIN volunteer_offers replacement ON replacement.organization_id=link.organization_id AND replacement.id=link.offer_id`
export const activePortalInvitation = `i.revoked_at IS NULL AND i.expires_at>? AND o.status='published'
  AND o.starts_at>? AND EXISTS(SELECT 1 FROM organization_memberships issuer
    WHERE issuer.id=i.issuer_membership_id AND issuer.organization_id=i.organization_id
      AND issuer.version=i.issuer_membership_version AND issuer.state='active')
  AND (link.invitation_id IS NULL OR replacement.state='offered' AND replacement.expires_at>?)`
