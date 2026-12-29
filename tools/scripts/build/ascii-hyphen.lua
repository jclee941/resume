-- Pandoc Lua filter: render ASCII hyphens with a Latin font glyph so
-- Noto Sans CJK's ToUnicode CMap cannot turn '-' into U+2011 (non-breaking
-- hyphen) while preserving native CJK kerning and pdftotext searchability.
local function replaceHyphens(inlines)
  local out = {}
  for _, el in ipairs(inlines) do
    if el.t == 'Str' and el.text:find('-', 1, true) then
      local pos = 1
      local text = el.text
      while pos <= #text do
        local found = text:find('-', pos, true)
        if not found then
          table.insert(out, pandoc.Str(text:sub(pos)))
          break
        end
        if found > pos then
          table.insert(out, pandoc.Str(text:sub(pos, found - 1)))
        end
        table.insert(out, pandoc.RawInline('latex', '\\ResumeAsciiHyphen{}'))
        pos = found + 1
      end
    else
      table.insert(out, el)
    end
  end
  return out
end

function Inlines(inlines)
  if not FORMAT:match('latex') then
    return inlines
  end
  return replaceHyphens(inlines)
end
