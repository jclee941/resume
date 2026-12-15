package main

import "fmt"

const defaultPDFLayoutProfile = "a4-pandoc"
const publicFullPDFLayoutProfile = "a4-pandoc-public-full"
const englishPDFLayoutProfile = "a4-pandoc-en"
const japanesePDFLayoutProfile = "a4-pandoc-ja"

type PDFLayoutProfile struct {
	Language      string
	Name          string
	HeaderPath    string
	PaperSize     string
	Margin        string
	FontSize      string
	LineStretch   string
	FontVariables []string
	ContactSource string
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
	publicFull := defaultPDFLayout
	publicFull.Name = publicFullPDFLayoutProfile
	publicFull.ContactSource = resumeVariants["master"].Source
	english := defaultPDFLayout
	english.Name = englishPDFLayoutProfile
	english.Language = "en-US"
	english.FontSize = "11pt"
	japanese := defaultPDFLayout
	japanese.Name = japanesePDFLayoutProfile
	japanese.Language = "ja-JP"
	japanese.HeaderPath = "tools/scripts/build/resume-style-ja.tex"
	japanese.FontSize = "12pt"
	japanese.Margin = "1.8cm"
	japanese.LineStretch = "1.22"
	return map[string]PDFLayoutProfile{
		publicFullPDFLayoutProfile: publicFull,
		japanesePDFLayoutProfile:   japanese,
		defaultPDFLayoutProfile:    defaultPDFLayout,
		englishPDFLayoutProfile:    english,
	}
}()

func layoutProfileByName(name string) (PDFLayoutProfile, error) {
	profile, ok := pdfLayoutProfiles[name]
	if !ok {
		return PDFLayoutProfile{}, fmt.Errorf("unknown layout profile: %s (available: %s)", name, defaultPDFLayoutProfile+", "+publicFullPDFLayoutProfile+", "+englishPDFLayoutProfile+", "+japanesePDFLayoutProfile)
	}
	return profile, nil
}
