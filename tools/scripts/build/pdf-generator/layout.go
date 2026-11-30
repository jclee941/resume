package main

import "fmt"

const defaultPDFLayoutProfile = "a4-pandoc"
const englishPDFLayoutProfile = "a4-pandoc-en"

type PDFLayoutProfile struct {
	Language      string
	Name          string
	HeaderPath    string
	PaperSize     string
	Margin        string
	FontSize      string
	LineStretch   string
	FontVariables []string
}

var defaultPDFLayout = PDFLayoutProfile{
	Name:        defaultPDFLayoutProfile,
	Language:    "ko-KR",
	HeaderPath:  "tools/scripts/build/resume-style.tex",
	PaperSize:   "a4",
	Margin:      "1.4cm",
	FontSize:    "9pt",
	LineStretch: "1.14",
	FontVariables: []string{
		"mainfont",
		"CJKmainfont",
		"sansfont",
	},
}

var pdfLayoutProfiles = func() map[string]PDFLayoutProfile {
	english := defaultPDFLayout
	english.Name = englishPDFLayoutProfile
	english.Language = "en-US"
	english.FontSize = "11pt"
	return map[string]PDFLayoutProfile{
		defaultPDFLayoutProfile: defaultPDFLayout,
		englishPDFLayoutProfile: english,
	}
}()

func layoutProfileByName(name string) (PDFLayoutProfile, error) {
	profile, ok := pdfLayoutProfiles[name]
	if !ok {
		return PDFLayoutProfile{}, fmt.Errorf("unknown layout profile: %s (available: %s)", name, defaultPDFLayoutProfile+", "+englishPDFLayoutProfile)
	}
	return profile, nil
}
