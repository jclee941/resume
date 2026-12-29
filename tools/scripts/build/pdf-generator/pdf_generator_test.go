package main

import (
	"bytes"
	"strings"
	"testing"
)

func TestResumeVariantsExposeRecruiterSummaryAndFullCV(t *testing.T) {
	t.Parallel()
	summary, summaryOK := resumeVariants["master"]
	full, fullOK := resumeVariants["full"]
	if !summaryOK || !fullOK {
		t.Fatal("master and full variants must both exist")
	}
	if summary.Source != "packages/data/resumes/master/resume_summary.md" {
		t.Fatalf("master source = %q", summary.Source)
	}
	if full.Source != "packages/data/resumes/master/resume_master.md" {
		t.Fatalf("full source = %q", full.Source)
	}
	if summary.Output == full.Output {
		t.Fatal("summary and full variants must use separate outputs")
	}
}

func TestNormalizePDFIDIsDeterministic(t *testing.T) {
	t.Parallel()
	input := []byte("%PDF-1.7\ntrailer\n/ID [<ABCDEF><123456>]\n%%EOF")
	first := normalizePdfID(input)
	second := normalizePdfID(input)
	if !bytes.Equal(first, second) {
		t.Fatal("normalized PDF IDs differ for identical input")
	}
	if bytes.Contains(first, []byte("ABCDEF")) || bytes.Contains(first, []byte("123456")) {
		t.Fatal("source PDF ID was not replaced")
	}
}

func TestPandocArgumentsPreserveCurrentDefaults(t *testing.T) {
	t.Parallel()

	args := strings.Join(pandocPDFArgs("resume.md", "resume.pdf", fontNanum), "\x00")
	for _, want := range []string{
		"--pdf-engine=xelatex",
		"tools/scripts/build/resume-style.tex",
		"tools/scripts/build/resume-typography.lua",
		"mainfont=NanumGothic",
		"monofont=D2Coding",
		"geometry:margin=1.4cm",
		"papersize=a4",
		"fontsize=9pt",
		"linestretch=1.14",
		"linkcolor:[HTML]{1E5663}",
	} {
		if !strings.Contains(args, want) {
			t.Fatalf("pandoc arguments missing %q: %v", want, args)
		}
	}
}

func TestPandocArgumentsPlaceThePhotoOnlyOnMasterDerivedResumes(t *testing.T) {
	t.Parallel()

	for _, source := range []string{
		"packages/data/resumes/master/resume_summary.md",
		"packages/data/resumes/generated/resume_short.md",
	} {
		args := strings.Join(pandocPDFArgs(source, "resume.pdf", fontNanum), "\x00")
		if !strings.Contains(args, "photo="+resumePhotoPath) || !strings.Contains(args, "resume-photo.lua") {
			t.Fatalf("%s: pandoc arguments miss the resume photo: %v", source, args)
		}
	}
	args := strings.Join(pandocPDFArgs("packages/data/resumes/applications/toss/toss_devops_engineer_resume.md", "resume.pdf", fontNanum), "\x00")
	if strings.Contains(args, "resume-photo.lua") {
		t.Fatalf("application resumes must keep their submitted form: %v", args)
	}
}

func TestNamedLayoutProfilePreservesPandocArguments(t *testing.T) {
	t.Parallel()

	profile, err := layoutProfileByName("a4-pandoc")
	if err != nil {
		t.Fatalf("resolve layout profile: %v", err)
	}
	args := strings.Join(pandocPDFArgsForProfile("resume.md", "resume.pdf", fontNanum, profile), "\x00")
	for _, want := range []string{
		"geometry:margin=1.4cm",
		"papersize=a4",
		"fontsize=9pt",
		"linestretch=1.14",
		"monofont=D2Coding",
	} {
		if !strings.Contains(args, want) {
			t.Fatalf("pandoc arguments missing %q: %v", want, args)
		}
	}
}

func TestLayoutProfileByNameRejectsUnknownProfile(t *testing.T) {
	t.Parallel()

	_, err := layoutProfileByName("missing")
	if err == nil || !strings.Contains(err.Error(), "unknown layout profile: missing") {
		t.Fatalf("unknown profile error = %v", err)
	}
}

func TestVariantsSelectKnownLayoutProfiles(t *testing.T) {
	t.Parallel()

	for name, variant := range resumeVariants {
		if _, err := layoutProfileByName(variant.LayoutProfile); err != nil {
			t.Fatalf("resume variant %q selects an invalid layout profile: %v", name, err)
		}
	}
	for name, variant := range docVariants {
		if _, err := layoutProfileByName(variant.LayoutProfile); err != nil {
			t.Fatalf("document variant %q selects an invalid layout profile: %v", name, err)
		}
	}
}

func TestPdfArgsIncludeAsciiHyphenFilterAndTitleMeta(t *testing.T) {
	t.Parallel()

	cases := []struct {
		profileName string
		font        string
		wantMain    string
		titleSuffix string
	}{
		{defaultPDFLayoutProfile, fontNotoSans, fontNotoSans, "Security Engineer 이력서"},
		{englishPDFLayoutProfile, fontNotoSans, "Noto Sans", "Security Engineer Resume"},
		{japanesePDFLayoutProfile, "Noto Sans CJK JP", "Noto Sans CJK JP", "職務経歴書"},
	}

	for _, tc := range cases {
		profile, err := layoutProfileByName(tc.profileName)
		if err != nil {
			t.Fatalf("resolve layout profile %s: %v", tc.profileName, err)
		}
		args := strings.Join(
			pandocPDFArgsForProfile("packages/data/resumes/master/resume_summary.md", "resume.pdf", tc.font, profile),
			"\x00",
		)
		for _, want := range []string{
			"mainfont=" + tc.wantMain,
			"sansfont=" + tc.wantMain,
			"CJKmainfont=" + tc.font,
			"tools/scripts/build/ascii-hyphen.lua",
			"title-meta=",
			tc.titleSuffix,
		} {
			if !strings.Contains(args, want) {
				t.Fatalf("%s: pandoc arguments missing %q: %v", tc.profileName, want, args)
			}
		}
		hyphenIdx := strings.Index(args, "tools/scripts/build/ascii-hyphen.lua")
		photoIdx := strings.Index(args, "tools/scripts/build/resume-photo.lua")
		if hyphenIdx < 0 || photoIdx < 0 || hyphenIdx >= photoIdx {
			t.Fatalf("%s: ascii-hyphen.lua must run before resume-photo.lua: %v", tc.profileName, args)
		}
	}
}

func TestLaTeXSpecialsEscapesTitleMeta(t *testing.T) {
	t.Parallel()

	escaped := latexSpecials.Replace(`A & B_C % # $ { } \`)
	for _, want := range []string{`\&`, `\_`, `\%`, `\#`, `\$`, `\{`, `\}`, `\textbackslash{}`} {
		if !strings.Contains(escaped, want) {
			t.Fatalf("latexSpecials output %q missing %q", escaped, want)
		}
	}
}
