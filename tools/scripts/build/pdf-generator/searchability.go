package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// Verify the public Korean summary against role and employer names that its
// Markdown actually includes. Ordinary Poppler extraction matches copy/search
// behavior more closely than raw PDF drawing order.
func verifySummarySearch() error {
	summary := resumeVariants["master"]
	markdown, err := os.ReadFile(filepath.Join(projectRoot, summary.Source))
	if err != nil {
		return err
	}
	raw, err := os.ReadFile(filepath.Join(projectRoot, masterResumeDir, masterResumeKoFile))
	if err != nil {
		return err
	}
	var master struct {
		Careers []struct{ Company, Role string }
	}
	if err := json.Unmarshal(raw, &master); err != nil {
		return err
	}
	output, err := exec.Command("pdftotext", filepath.Join(projectRoot, summary.Output), "-").Output()
	if err != nil {
		return fmt.Errorf("extract Korean summary with pdftotext (Poppler): %w", err)
	}
	extracted := strings.Join(strings.Fields(string(output)), " ")
	checked := 0
	for _, career := range master.Careers {
		for _, term := range []string{career.Company, career.Role} {
			if term == "" || !strings.Contains(string(markdown), term) {
				continue
			}
			if !strings.Contains(extracted, term) {
				return fmt.Errorf("Korean summary PDF is missing the searchable phrase %q", term)
			}
			checked++
		}
	}
	if checked == 0 {
		return fmt.Errorf("no career names or roles from the master were found in the Korean summary source")
	}
	fmt.Printf("Korean summary PDF: verified %d employer and role entries.\n", checked)
	return nil
}
