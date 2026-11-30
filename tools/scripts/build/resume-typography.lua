-- Pandoc Lua filter: Korean resume typography polish for XeLaTeX output.
-- - Inserts \allowbreak{} after middle dots (·) inside plain text strings.
-- - Removes HorizontalRule blocks immediately before top-level headings or \newpage.
-- - Styles remaining HorizontalRule blocks as subtle full-width rules.
-- - Prevents orphaned headings and single-line career date/label splits via \needspace + \nopagebreak.

local function latexInlines(inlines)
  local doc = pandoc.Pandoc({ pandoc.Plain(inlines) })
  local out = pandoc.write(doc, 'latex'):gsub('%s+$', '')
  return out
end

local function isNewpageBlock(block)
  if not block or block.t ~= 'RawBlock' or not block.format:match('latex') then
    return false
  end
  return block.text:find('\\newpage', 1, true) ~= nil
    or block.text:find('\\pagebreak', 1, true) ~= nil
    or block.text:find('\\clearpage', 1, true) ~= nil
end

-- Split a heading's inlines on the first " | " separator if present.
local function splitPipeHeading(inlines)
  for idx = 1, #inlines do
    local cur = inlines[idx]
    local prev = inlines[idx - 1]
    local nextInline = inlines[idx + 1]
    if cur.t == 'Str' and cur.text == '|' and prev and prev.t == 'Space' and nextInline and nextInline.t == 'Space' then
      local left = {}
      local right = {}
      for i = 1, idx - 2 do
        table.insert(left, inlines[i])
      end
      for i = idx + 2, #inlines do
        table.insert(right, inlines[i])
      end
      return left, right
    end
  end
  return nil, nil
end

local function addBreakableDots(inlines)
  local out = {}
  local midDot = '\194\183' -- UTF-8 U+00B7 (·)
  for _, el in ipairs(inlines) do
    if el.t == 'Str' and el.text:find(midDot, 1, true) then
      local pos = 1
      local text = el.text
      while pos <= #text do
        local found = text:find(midDot, pos, true)
        if not found then
          table.insert(out, pandoc.Str(text:sub(pos)))
          break
        end
        local before = text:sub(pos, found + #midDot - 1)
        table.insert(out, pandoc.Str(before))
        if found + #midDot <= #text then
          table.insert(out, pandoc.RawInline('latex', '\\allowbreak{}'))
        end
        pos = found + #midDot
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
  return addBreakableDots(inlines)
end

function Blocks(blocks)
  if not FORMAT:match('latex') then
    return blocks
  end
  local out = {}
  local prevWasH3 = false
  local pendingSubRule = false

  for idx, block in ipairs(blocks) do
    if block.t == 'HorizontalRule' then
      local nxt = blocks[idx + 1]
      local skip = (not nxt)
        or (nxt.t == 'Header' and nxt.level <= 2)
        or isNewpageBlock(nxt)
        or pendingSubRule
        or #out == 0
      if not skip then
        table.insert(
          out,
          pandoc.RawBlock(
            'latex',
            '\\par\\vspace{0.25em}{\\color{ResumeRule}\\hrule height 0.35pt}\\vspace{0.3em}'
          )
        )
        pendingSubRule = true
      end
      prevWasH3 = false
    elseif block.t == 'Header' then
      pendingSubRule = false
      if block.level == 2 then
        table.insert(out, pandoc.RawBlock('latex', '\\needspace{8\\baselineskip}'))
        table.insert(out, block)
        prevWasH3 = false
      elseif block.level == 3 then
        local left, right = splitPipeHeading(block.content)
        local bodyLatex
        if left and right then
          bodyLatex = '\\textcolor{ResumeAccentDark}{' .. latexInlines(left) .. '}'
            .. '{\\normalfont\\color{ResumeRule}\\enspace|\\enspace}'
            .. '\\textcolor{ResumeSlate}{' .. latexInlines(right) .. '}'
        else
          bodyLatex = latexInlines(block.content)
        end
        table.insert(
          out,
          pandoc.RawBlock(
            'latex',
            '\\needspace{7\\baselineskip}\\subsubsection*{' .. bodyLatex .. '}\\nopagebreak'
          )
        )
        prevWasH3 = true
      elseif block.level == 4 then
        local left, right = splitPipeHeading(block.content)
        local lineLatex
        if left and right then
          lineLatex = '{\\small\\bfseries\\color{ResumeAccentDark}' .. latexInlines(left) .. '}'
            .. '{\\footnotesize\\normalfont\\color{ResumeRule}\\enspace|\\enspace}'
            .. '{\\footnotesize\\normalfont\\color{ResumeMuted}' .. latexInlines(right) .. '}'
        else
          lineLatex = '{\\small\\bfseries\\color{ResumeAccentDark}' .. latexInlines(block.content) .. '}'
        end
        table.insert(
          out,
          pandoc.RawBlock(
            'latex',
            '\\needspace{4\\baselineskip}\\par\\vspace{0.42em}\\noindent'
              .. lineLatex
              .. '\\par\\nopagebreak\\vspace{0.12em}'
          )
        )
        prevWasH3 = false
      else
        table.insert(out, block)
        prevWasH3 = false
      end
    elseif block.t == 'Para' then
      pendingSubRule = false
      local plainText = pandoc.utils.stringify(block):gsub('^%s+', ''):gsub('%s+$', '')
      if prevWasH3 and plainText:match('^%d%d%d%d%.%d%d') then
        table.insert(
          out,
          pandoc.RawBlock(
            'latex',
            '{\\noindent\\footnotesize\\color{ResumeMuted}'
              .. latexInlines(block.content)
              .. '\\par}\\nopagebreak\\vspace{0.2em}'
          )
        )
        prevWasH3 = false
      elseif plainText == '주요 업무' or plainText == '주요 성과' then
        table.insert(
          out,
          pandoc.RawBlock(
            'latex',
            '\\needspace{2.5\\baselineskip}\\par\\vspace{0.18em}{\\noindent\\footnotesize\\bfseries\\color{ResumeSlate}'
              .. latexInlines(block.content)
              .. '\\par}\\nopagebreak\\vspace{-0.08em}'
          )
        )
        prevWasH3 = false
      else
        table.insert(out, block)
        prevWasH3 = false
      end
    else
      pendingSubRule = false
      table.insert(out, block)
      prevWasH3 = false
    end
  end
  return out
end
