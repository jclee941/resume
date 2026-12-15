package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestPublicFullUsesSummaryContactsOnly(t *testing.T) {
	full := resumeVariants["full"]
	public := resumeVariants["public-full"]
	if full.Source != public.Source || public.Output != masterResumeDir+"/resume_full_public.pdf" || full.Output == public.Output {
		t.Fatal("the two CVs need the same body and separate output paths")
	}
	for _, variant := range []Variant{public, full, resumeVariants["master"]} {
		profile, err := layoutProfileByName(variant.LayoutProfile)
		if err != nil {
			t.Fatal(err)
		}
		args := pandocPDFArgsForProfile(variant.Source, variant.Output, variant.Font, profile)
		usesSummary := strings.Contains(strings.Join(args, "\x00"), "public-contact-source="+resumeVariants["master"].Source)
		if usesSummary != (variant == public) {
			t.Errorf("unexpected contact source for %s", variant.Output)
		}
	}
}

func TestPublicContactProjection(t *testing.T) {
	if _, err := exec.LookPath("pandoc"); err != nil {
		t.Skip("Pandoc is required to exercise the PDF filter")
	}
	summary := filepath.Join(t.TempDir(), "summary.md")
	convert := func(source, contacts string) (string, error) {
		if err := os.WriteFile(summary, []byte(contacts), 0600); err != nil {
			t.Fatal(err)
		}
		cmd := exec.Command("pandoc", "-f", "markdown", "-t", "latex",
			"--metadata", "photo=portrait.jpg", "--metadata", "public-contact-source="+summary,
			"--lua-filter", "../resume-photo.lua")
		cmd.Stdin = strings.NewReader(source)
		out, err := cmd.CombinedOutput()
		return string(out), err
	}
	source := "# Example\n\n## 연락처\n\n- 전화: PRIVATE\n\nEXTRA\n\n---\n\n## Experience\n\nKept\n"
	contacts := "## 연락처\n\n- <public@example.org>\n"
	out, err := convert(source, contacts)
	if err != nil || strings.Contains(out, "PRIVATE") || strings.Contains(out, "EXTRA") ||
		!strings.Contains(out, "public@example.org") || !strings.Contains(out, "Kept") {
		t.Fatalf("unexpected public document: %v, %s", err, out)
	}
	if _, err := convert(source, "No contact section"); err == nil {
		t.Fatal("missing public contacts must stop generation")
	}
	if _, err := convert("# Example\n\nPRIVATE", contacts); err == nil {
		t.Fatal("a missing private contact boundary must stop generation")
	}
}
