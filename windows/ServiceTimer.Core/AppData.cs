namespace ServiceTimer;

/// <summary>Where the apps keep their files.</summary>
public static class AppData
{
    /// <summary>The folder the older Electron kiosk used, so an upgrade finds its data.</summary>
    public static string Kiosk => Root("Planning Center Kiosk");
    public static string Remote => Root("Service Timer Remote");

    private static string Root(string name)
    {
#if QA
        if (Environment.GetEnvironmentVariable("SERVICE_TIMER_QA_DATA") is { Length: > 0 } folder) return Path.Combine(folder, name);
#endif
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), name);
    }

#if QA
    /// <summary>Test builds only: use sample plans and never contact Planning Center.</summary>
    public static bool SyntheticPlanningCenter => Environment.GetEnvironmentVariable("SERVICE_TIMER_QA_SYNTHETIC_PCO") == "1";
#endif
}
