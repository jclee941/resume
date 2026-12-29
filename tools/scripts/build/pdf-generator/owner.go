package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
)

const (
	masterResumeDir     = "packages/data/resumes/master"
	masterResumeKoFile  = "resume_data.json"
	masterResumeEnFile  = "resume_data_en.json"
	masterResumeJaFile  = "resume_data_ja.json"
	ownerNameLaTeXMacro = `\ResumeOwnerName`
)

var latexSpecials = strings.NewReplacer(
	`\`, `\textbackslash{}`,
	`&`, `\&`,
	`%`, `\%`,
	`$`, `\$`,
	`#`, `\#`,
	`_`, `\_`,
	`{`, `\{`,
	`}`, `\}`,
	`~`, `\textasciitilde{}`,
	`^`, `\textasciicircum{}`,
)

// masterPersonalName reads personal.name from a master resume data file and
// returns an empty string when the file is missing or malformed.
func masterPersonalName(file string) string {
	raw, err := os.ReadFile(filepath.Join(projectRoot, masterResumeDir, file))
	if err != nil {
		return ""
	}
	var data struct {
		Personal struct {
			Name string `json:"name"`
		} `json:"personal"`
	}
	if err := json.Unmarshal(raw, &data); err != nil {
		return ""
	}
	return data.Personal.Name
}

// ownerMetadataArgs returns the pandoc arguments that carry the resume owner's
// name: the PDF author and title metadata plus the page-header macro used by
// resume-style.tex.
func ownerMetadataArgs(language string) []string {
	headerName := masterPersonalName(masterResumeKoFile)
	authorName := masterPersonalName(masterResumeEnFile)
	if authorName == "" {
		authorName = headerName
	}
	titleSuffix := "Security Engineer 이력서"
	switch language {
	case "en-US":
		headerName = authorName
		titleSuffix = "Security Engineer Resume"
	case "ja-JP":
		headerName = masterPersonalName(masterResumeJaFile)
		titleSuffix = "職務経歴書"
	}
	titleMeta := strings.TrimSpace(headerName)
	if titleMeta != "" {
		titleMeta += " - " + titleSuffix
	} else {
		titleMeta = titleSuffix
	}
	return []string{
		"--metadata", "author=" + authorName,
		"-V", "title-meta=" + latexSpecials.Replace(titleMeta),
		"-V", `header-includes=\def` + ownerNameLaTeXMacro + `{` + latexSpecials.Replace(headerName) + `}`,
	}
}
