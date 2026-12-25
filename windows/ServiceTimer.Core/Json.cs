using System.Text.Json;
using System.Text.Json.Nodes;

namespace ServiceTimer;

/// <summary>Forgiving reads: a missing or mistyped field is null.</summary>
public static class Json
{
    private static JsonNode? Field(JsonNode? node, string name) =>
        node is JsonObject item && item.TryGetPropertyValue(name, out var value) ? value : null;

    public static string? Text(this JsonNode? node, string name) =>
        Field(node, name) is JsonValue value && value.TryGetValue<string>(out var text) ? text : null;

    public static bool Flag(this JsonNode? node, string name) =>
        Field(node, name) is JsonValue value && value.GetValueKind() == JsonValueKind.True;

    public static double? Number(this JsonNode? node, string name) =>
        Field(node, name) is JsonValue value && value.GetValueKind() == JsonValueKind.Number ? Number(value) : null;

    public static JsonObject? Child(this JsonNode? node, string name) => Field(node, name) as JsonObject;

    public static IReadOnlyList<JsonObject> List(this JsonNode? node, string name) =>
        Field(node, name) is JsonArray list ? [.. list.OfType<JsonObject>()] : [];

    public static JsonObject? ParseObject(string text)
    {
        try { return JsonNode.Parse(text) as JsonObject; }
        catch (JsonException) { return null; }
    }

    // A parsed value converts by itself; one built in code keeps its own type.
    private static double Number(JsonValue value) => double.Parse(value.ToJsonString(), System.Globalization.CultureInfo.InvariantCulture);
}
