-- Pandoc Lua filter: place the resume photo beside the name header in LaTeX output,
-- folding any top-level "연락처" contact section cleanly into compact header lines.
-- Enabled with --metadata photo=<path>.
local PHOTO_WIDTH = '2.3cm'
local HEADLINE_MAX_CHARS = 60

local function latex(inlines)
  local out = pandoc.write(pandoc.Pandoc({ pandoc.Plain(inlines) }), 'latex'):gsub('%s+$', '')
  return out
end

local function plainLen(inlines)
  local text = pandoc.utils.stringify(inlines)
  return utf8.len(text) or #text
end

local function photoBox(path)
  return '\\begin{minipage}[t]{' .. PHOTO_WIDTH .. '}\\vspace{0pt}\\raggedleft'
    .. '\\fboxsep=0pt\\fboxrule=0.4pt\\fcolorbox{ResumeRule}{white}{\\includegraphics[width='
    .. PHOTO_WIDTH .. ']{' .. path .. '}}\\end{minipage}'
end

-- Split a contact bullet item on " | " into individual contact snippets so both
-- multi-item summary bullets and single-item master bullets format uniformly.
local function splitPipeItems(inlines, outList)
  local current = {}
  local function flush()
    if #current == 0 then
      return
    end
    local tex = '\\mbox{' .. latex(current) .. '}'
    table.insert(outList, { tex = tex, len = plainLen(current) })
  end
  for idx, el in ipairs(inlines) do
    local prev = inlines[idx - 1]
    local nxt = inlines[idx + 1]
    if el.t == 'Str' and el.text == '|' and prev and prev.t == 'Space' and nxt and nxt.t == 'Space' then
      -- Pop trailing space already added to current.
      if #current > 0 and current[#current].t == 'Space' then
        table.remove(current)
      end
      flush()
      current = {}
    elseif not (#current == 0 and el.t == 'Space') then
      table.insert(current, el)
    end
  end
  flush()
end

local function extractContactSegments(blocks)
  for idx, block in ipairs(blocks) do
    local heading = block.t == 'Header' and block.level == 2 and pandoc.utils.stringify(block)
    if heading == '연락처' or heading == 'Contact' or heading == '連絡先' then
      local nxt = blocks[idx + 1]
      if nxt and nxt.t == 'BulletList' then
        local segments = {}
        for _, item in ipairs(nxt.content) do
          local first = item[1]
          if first and (first.t == 'Plain' or first.t == 'Para') then
            splitPipeItems(first.content, segments)
          end
        end
        return segments, idx
      end
    end
  end
  return nil, nil
end

local function formatContactLines(segments)
  if not segments or #segments == 0 then
    return ''
  end
  local sep = '{\\color{ResumeRule}\\enspace|\\enspace}'
  local maxRowChars = 76
  local lines = {}
  local row = {}
  local rowLen = 0
  for _, seg in ipairs(segments) do
    local added = seg.len + (#row > 0 and 3 or 0)
    if #row > 0 and (rowLen + added > maxRowChars or #row >= 3) then
      table.insert(lines, table.concat(row, sep))
      row = { seg.tex }
      rowLen = seg.len
    else
      table.insert(row, seg.tex)
      rowLen = rowLen + added
    end
  end
  if #row > 0 then
    table.insert(lines, table.concat(row, sep))
  end
  return '\\par\\vspace{0.4em}{\\footnotesize\\color{ResumeText}\\raggedright '
    .. table.concat(lines, ' \\\\\n') .. '\\par}'
end

function Pandoc(doc)
  local photo = doc.meta.photo and pandoc.utils.stringify(doc.meta.photo) or ''
  if photo == '' or not FORMAT:match('latex') then
    return doc
  end
  local blocks = doc.blocks
  local contactSegments, contactIdx = extractContactSegments(blocks)
  -- Only the public long CV uses the summary's approved contact list. Drop the
  -- entire private section, including any additional paragraphs or fields.
  if doc.meta['public-contact-source'] then
    assert(contactIdx, 'Missing full CV contact section')
    local path = pandoc.utils.stringify(doc.meta['public-contact-source'])
    local source = assert(io.open(path, 'r'))
    local summary = pandoc.read(source:read('*a'), 'markdown')
    source:close()
    summary = summary:walk({
      Inlines = function(inlines)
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
      end,
    })
    contactSegments = extractContactSegments(summary.blocks)
    assert(contactSegments and #contactSegments > 0, 'Missing public summary contacts')
    while blocks[contactIdx + 2] do
      local block = blocks[contactIdx + 2]
      if block.t == 'Header' and block.level <= 2 then break end
      table.remove(blocks, contactIdx + 2)
    end
  end
  if contactIdx then
    table.remove(blocks, contactIdx) -- Header: 연락처
    table.remove(blocks, contactIdx) -- BulletList
    if blocks[contactIdx] and blocks[contactIdx].t == 'HorizontalRule' then
      table.remove(blocks, contactIdx)
    end
  end

  for index, block in ipairs(blocks) do
    if block.t == 'Header' and block.level == 1 then
      local left = '{\\Large\\bfseries\\color{ResumeSlate}' .. latex(block.content) .. '\\par}'
      local consumed = 1
      local headline = blocks[index + 1]
      if headline and headline.t == 'Para' then
        local text = pandoc.utils.stringify(headline)
        if (utf8.len(text) or #text) <= HEADLINE_MAX_CHARS then
          left = left .. '\\vspace{0.25em}{\\normalsize\\color{ResumeAccentDark}'
            .. latex(headline.content) .. '\\par}'
          consumed = 2
        end
      end
      left = left .. formatContactLines(contactSegments)
      local header = '\\noindent\\begin{minipage}[t]{\\dimexpr\\textwidth-' .. PHOTO_WIDTH
        .. '-1.2em\\relax}\\vspace{0pt}' .. left .. '\\end{minipage}\\hfill' .. photoBox(photo)
        .. '\\par\\vspace{0.45em}{\\color{ResumeRule}\\hrule height 0.5pt}\\vspace{0.55em}'
      for _ = 1, consumed do
        table.remove(blocks, index)
      end
      table.insert(blocks, index, pandoc.RawBlock('latex', header))
      return doc
    end
  end
  table.insert(blocks, 1, pandoc.RawBlock('latex', '\\noindent\\hfill' .. photoBox(photo) .. '\\par\\vspace{0.5em}'))
  return doc
end
