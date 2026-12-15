package protocol

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/theholocoder/loom/bridge/shellenv"
)

type claudeSkillsParams struct {
	Directory string `json:"directory"`
}

type claudeSkillsResult struct {
	Skills []claudeSkillEntry `json:"skills"`
}

type claudeSkillEntry struct {
	Name   string `json:"name"`
	Source string `json:"source"`
}

// installedPlugins is what claude 2.1.332 writes to plugins/installed_plugins.json, keyed by `plugin@marketplace`.
type installedPlugins struct {
	Plugins map[string][]pluginInstall `json:"plugins"`
}

type pluginInstall struct {
	Scope       string `json:"scope"`
	ProjectPath string `json:"projectPath"`
	InstallPath string `json:"installPath"`
}

// pluginManifest's skills each name a skill folder or a folder of them; Claude Code reads `skills/` when it names none.
type pluginManifest struct {
	Skills []string `json:"skills"`
}

func claudeSkills(env shellenv.Env, home string, params claudeSkillsParams) (*claudeSkillsResult, *Error) {
	if params.Directory == "" {
		return nil, &Error{Code: "bad_params", Message: "claude.skills needs a directory"}
	}
	config := claudeConfigDir(env, home)
	skills := []claudeSkillEntry{}
	skills = append(skills, skillsIn(filepath.Join(params.Directory, ".claude", "skills"), "", "project")...)
	skills = append(skills, skillsIn(filepath.Join(config, "skills"), "", "personal")...)
	skills = append(skills, pluginSkills(filepath.Join(config, "plugins", "installed_plugins.json"), params.Directory)...)
	sort.SliceStable(skills, func(i, j int) bool { return skills[i].Name < skills[j].Name })
	return &claudeSkillsResult{Skills: skills}, nil
}

func skillsIn(folder, plugin, source string) []claudeSkillEntry {
	named := func(name string) claudeSkillEntry {
		if plugin != "" {
			name = plugin + ":" + name
		}
		return claudeSkillEntry{Name: name, Source: source}
	}
	if isSkill(folder) {
		return []claudeSkillEntry{named(filepath.Base(folder))}
	}
	entries, _ := os.ReadDir(folder)
	var skills []claudeSkillEntry
	for _, entry := range entries {
		if isSkill(filepath.Join(folder, entry.Name())) {
			skills = append(skills, named(entry.Name()))
		}
	}
	return skills
}

func isSkill(folder string) bool {
	_, err := os.Stat(filepath.Join(folder, "SKILL.md"))
	return err == nil
}

func pluginSkills(manifest, directory string) []claudeSkillEntry {
	data, err := os.ReadFile(manifest)
	if err != nil {
		return nil
	}
	var installed installedPlugins
	if json.Unmarshal(data, &installed) != nil {
		return nil
	}
	var skills []claudeSkillEntry
	for key, installs := range installed.Plugins {
		plugin, _, _ := strings.Cut(key, "@")
		for _, install := range installs {
			source := "personal"
			if install.Scope == "project" || install.Scope == "local" {
				if resolved(install.ProjectPath) != resolved(directory) {
					continue
				}
				source = "project"
			}
			for _, folder := range pluginSkillFolders(install.InstallPath) {
				skills = append(skills, skillsIn(folder, plugin, source)...)
			}
		}
	}
	return skills
}

func pluginSkillFolders(installPath string) []string {
	var manifest pluginManifest
	if data, err := os.ReadFile(filepath.Join(installPath, ".claude-plugin", "plugin.json")); err == nil {
		_ = json.Unmarshal(data, &manifest)
	}
	if len(manifest.Skills) == 0 {
		return []string{filepath.Join(installPath, "skills")}
	}
	folders := make([]string, 0, len(manifest.Skills))
	for _, folder := range manifest.Skills {
		folders = append(folders, filepath.Join(installPath, folder))
	}
	return folders
}
