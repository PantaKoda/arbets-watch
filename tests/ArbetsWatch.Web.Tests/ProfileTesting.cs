using ArbetsWatch.Web.Pipeline;

namespace ArbetsWatch.Web.Tests;

internal static class ProfileTesting
{
    /// <summary>The profile with one search holding these occupation and word rules (an old single rule set's shape).</summary>
    public static WatchProfile WithSearch(
        this WatchProfile profile,
        ConceptRule? fields = null,
        ConceptRule? groups = null,
        KeywordRule? title = null,
        KeywordRule? description = null,
        string id = WatchProfile.LegacySearchId,
        string name = WatchProfile.LegacySearchName) =>
        profile with { Searches = [.. profile.Searches, Search(id, name, fields, groups, title, description)] };

    public static SearchRule Search(
        string id,
        string name,
        ConceptRule? fields = null,
        ConceptRule? groups = null,
        KeywordRule? title = null,
        KeywordRule? description = null) => new()
        {
            Id = id,
            Name = name,
            OccupationFields = fields ?? new(),
            OccupationGroups = groups ?? new(),
            Title = title ?? new(),
            Description = description ?? new(),
        };
}
