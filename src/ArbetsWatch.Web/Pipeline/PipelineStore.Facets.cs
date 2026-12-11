using ArbetsWatch.Core.Ads;

namespace ArbetsWatch.Web.Pipeline;

/// <summary>
/// The facts of one mirror ad as JobStream gave them, checked and capped like the details from JobSearch: concept IDs
/// must look like taxonomy IDs, labels are cut at 200 characters, an organisation number is ten digits or absent.
/// </summary>
public sealed record AdFacet(
    string AdId,
    DateTimeOffset ChangedUtc,
    DateTimeOffset? LastPublicationUtc,
    string? OrgNumber,
    Concept? Occupation,
    Concept? OccupationGroup,
    Concept? OccupationField,
    Concept? EmploymentType,
    Concept? Duration,
    bool? DrivingLicenceRequired,
    bool? ExperienceRequired)
{
    public static AdFacet? From(AdSummary ad) => ad.Facets is not { } f
        ? null
        : new(
            ad.Id,
            ad.ChangedUtc,
            ad.LastPublicationUtc,
            AdFactsParser.OrgNumber(f.OrganizationNumber),
            Checked(f.OccupationId, f.OccupationLabel),
            Checked(f.OccupationGroupId, f.OccupationGroupLabel),
            Checked(f.OccupationFieldId, f.OccupationFieldLabel),
            Checked(f.EmploymentTypeId, f.EmploymentTypeLabel),
            Checked(f.DurationId, f.DurationLabel),
            f.DrivingLicenseRequired,
            f.ExperienceRequired);

    /// <summary>What the rules see: these facts, with the cache's title and employer, and no text (it isn't kept here).</summary>
    public AdFacts ToFacts(string headline, string? employer) => new()
    {
        Id = AdId,
        Headline = headline,
        Employer = employer,
        OrgNumber = OrgNumber,
        Occupation = Occupation,
        OccupationGroup = OccupationGroup,
        OccupationField = OccupationField,
        EmploymentType = EmploymentType,
        Duration = Duration,
        DrivingLicenceRequired = DrivingLicenceRequired,
        ExperienceRequired = ExperienceRequired,
    };

    private static Concept? Checked(string? id, string? label)
    {
        id = id?.Trim();
        if (id is null || !AdFactsParser.ConceptId().IsMatch(id))
        {
            return null;
        }

        label = string.IsNullOrWhiteSpace(label) ? id : label.Trim();
        return new Concept(id, label.Length > 200 ? label[..200] : label);
    }
}

public sealed partial class PipelineStore
{
    /// <summary>
    /// Stores the facts of these ads. A state older than the one stored is ignored (records can arrive out of order,
    /// as in the cache itself), so the newest state wins.
    /// </summary>
    public Task<int> UpsertFacetsAsync(IReadOnlyList<AdFacet> facets, DateTimeOffset now, CancellationToken ct = default) =>
        facets.Count == 0
            ? Task.FromResult(0)
            : WriteAsync((connection, transaction) =>
            {
                // One row per ad: the newest state of the batch.
                var rows = facets.GroupBy(f => f.AdId, StringComparer.Ordinal).Select(g => g.MaxBy(f => f.ChangedUtc)!).ToList();
                return Execute(connection, transaction, """
                    INSERT INTO ad_facet (ad_id, changed_utc, last_publication_utc, org_number, occupation_id, occupation_label, group_id, group_label,
                        field_id, field_label, employment_type_id, employment_type_label, duration_id, duration_label, driving_licence, experience, captured_utc)
                    SELECT u.*, @now FROM unnest(@ids, @changed, @last, @org, @oid, @olabel, @gid, @glabel, @fid, @flabel, @eid, @elabel, @did, @dlabel,
                        @licence, @experience) AS u
                    ON CONFLICT (ad_id) DO UPDATE SET
                        changed_utc = excluded.changed_utc, last_publication_utc = excluded.last_publication_utc, org_number = excluded.org_number,
                        occupation_id = excluded.occupation_id, occupation_label = excluded.occupation_label,
                        group_id = excluded.group_id, group_label = excluded.group_label, field_id = excluded.field_id, field_label = excluded.field_label,
                        employment_type_id = excluded.employment_type_id, employment_type_label = excluded.employment_type_label,
                        duration_id = excluded.duration_id, duration_label = excluded.duration_label,
                        driving_licence = excluded.driving_licence, experience = excluded.experience, captured_utc = excluded.captured_utc
                    WHERE excluded.changed_utc >= ad_facet.changed_utc
                    """,
                    ("@now", now),
                    ("@ids", rows.Select(r => r.AdId).ToArray()),
                    ("@changed", rows.Select(r => r.ChangedUtc.UtcDateTime).ToArray()),
                    ("@last", rows.Select(r => r.LastPublicationUtc?.UtcDateTime).ToArray()),
                    ("@org", rows.Select(r => r.OrgNumber).ToArray()),
                    ("@oid", rows.Select(r => r.Occupation?.Id).ToArray()),
                    ("@olabel", rows.Select(r => r.Occupation?.Label).ToArray()),
                    ("@gid", rows.Select(r => r.OccupationGroup?.Id).ToArray()),
                    ("@glabel", rows.Select(r => r.OccupationGroup?.Label).ToArray()),
                    ("@fid", rows.Select(r => r.OccupationField?.Id).ToArray()),
                    ("@flabel", rows.Select(r => r.OccupationField?.Label).ToArray()),
                    ("@eid", rows.Select(r => r.EmploymentType?.Id).ToArray()),
                    ("@elabel", rows.Select(r => r.EmploymentType?.Label).ToArray()),
                    ("@did", rows.Select(r => r.Duration?.Id).ToArray()),
                    ("@dlabel", rows.Select(r => r.Duration?.Label).ToArray()),
                    ("@licence", rows.Select(r => r.DrivingLicenceRequired).ToArray()),
                    ("@experience", rows.Select(r => r.ExperienceRequired).ToArray()));
            }, ct);

    /// <summary>Forgets the facts of removed ads.</summary>
    public Task<int> DeleteFacetsAsync(IReadOnlyCollection<string> ids, CancellationToken ct = default) =>
        ids.Count == 0
            ? Task.FromResult(0)
            : WriteAsync((connection, transaction) =>
                Execute(connection, transaction, "DELETE FROM ad_facet WHERE ad_id = ANY(@ids)", ("@ids", ids.ToArray())), ct);

    /// <summary>Forgets the facts of ads whose last day of publication is more than a day past.</summary>
    public Task<int> PruneFacetsAsync(DateTimeOffset now, CancellationToken ct = default) =>
        WriteAsync((connection, transaction) =>
            Execute(connection, transaction, "DELETE FROM ad_facet WHERE last_publication_utc < @cutoff", ("@cutoff", now.AddDays(-1))), ct);

    public Task<IReadOnlyDictionary<string, AdFacet>> GetFacetsAsync(IReadOnlyCollection<string> ids, CancellationToken ct = default) =>
        ReadAsync<IReadOnlyDictionary<string, AdFacet>>((connection, transaction) =>
        {
            var found = new Dictionary<string, AdFacet>(StringComparer.Ordinal);
            foreach (var chunk in ids.Chunk(5000))
            {
                using var command = Command(connection, transaction, """
                    SELECT ad_id, changed_utc, last_publication_utc, org_number, occupation_id, occupation_label, group_id, group_label,
                           field_id, field_label, employment_type_id, employment_type_label, duration_id, duration_label, driving_licence, experience
                    FROM ad_facet WHERE ad_id = ANY(@ids)
                    """, ("@ids", chunk));
                using var r = command.ExecuteReader();
                while (r.Read())
                {
                    found[r.GetString(0)] = new AdFacet(
                        r.GetString(0), Time(r, 1)!.Value, Time(r, 2), Text(r, 3),
                        ConceptAt(r, 4), ConceptAt(r, 6), ConceptAt(r, 8), ConceptAt(r, 10), ConceptAt(r, 12),
                        r.IsDBNull(14) ? null : r.GetBoolean(14), r.IsDBNull(15) ? null : r.GetBoolean(15));
                }
            }

            return found;
        }, ct);

    /// <summary>When this server began keeping facts; set to <paramref name="now"/> the first time it is asked.</summary>
    public async Task<DateTimeOffset> FacetsSinceAsync(DateTimeOffset now, CancellationToken ct = default)
    {
        if (long.TryParse(await GetMetaAsync(MetaKeys.FacetsSince, ct).ConfigureAwait(false), System.Globalization.NumberStyles.None,
                System.Globalization.CultureInfo.InvariantCulture, out var ms))
        {
            return FromMs(ms);
        }

        await SetMetaAsync(MetaKeys.FacetsSince, Invariant(Ms(now)), ct).ConfigureAwait(false);
        return FromMs(Ms(now));
    }

    public Task<long> CountFacetsAsync(CancellationToken ct = default) =>
        ReadAsync((connection, transaction) => Count(connection, transaction, "SELECT COUNT(*) FROM ad_facet"), ct);
}
