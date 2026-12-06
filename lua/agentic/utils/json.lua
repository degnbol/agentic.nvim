--- @class agentic.utils.json
local M = {}

--- `value`, with a JSON `null` (`vim.NIL` from `vim.json.decode`) read as
--- absent.
--- @generic T
--- @param value T|vim.NIL
--- @return T|nil
function M.present(value)
    if value == vim.NIL then
        return nil
    end
    return value
end

--- The index of the first non-whitespace character of `text` at or after
--- `i`.
--- @param text string
--- @param i integer
--- @return integer|nil
local function skip_space(text, i)
    return text:find("[^ \t\r\n]", i)
end

--- The index of the quote that closes the string opening at `i`.
--- @param text string
--- @param i integer The index of the opening quote
--- @return integer|nil
local function string_end(text, i)
    local j = i + 1
    while true do
        local k = text:find('["\\]', j)
        if not k or text:sub(k, k) == '"' then
            return k
        end
        j = k + 2
    end
end

--- The index of the last character of the value starting at `i`.
--- @param text string
--- @param i integer
--- @return integer|nil
local function value_end(text, i)
    local first = text:sub(i, i)
    if first == '"' then
        return string_end(text, i)
    end
    if first ~= "{" and first ~= "[" then
        local after = text:find("[,}%]%s]", i)
        return (after or #text + 1) - 1
    end
    local depth = 0
    local j = i
    while true do
        local k = text:find('[%[%]{}"]', j)
        if not k then
            return nil
        end
        local char = text:sub(k, k)
        if char == '"' then
            k = string_end(text, k)
            if not k then
                return nil
            end
        elseif char == "{" or char == "[" then
            depth = depth + 1
        else
            depth = depth - 1
            if depth == 0 then
                return k
            end
        end
        j = k + 1
    end
end

--- The members of the object opening at `i`, in text order.
--- @param text string Valid JSON
--- @param i integer The index of the opening brace
--- @return { key: string, value: integer }[] members `value` is the index of the member's value
local function members(text, i)
    local found = {}
    local j = skip_space(text, i + 1)
    while j and text:sub(j, j) == '"' do
        local key_end = assert(string_end(text, j))
        local colon = assert(skip_space(text, key_end + 1))
        local value = assert(skip_space(text, colon + 1))
        table.insert(found, {
            key = vim.json.decode(text:sub(j, key_end)),
            value = value,
        })
        local next_char = skip_space(text, assert(value_end(text, value)) + 1)
        if not next_char or text:sub(next_char, next_char) ~= "," then
            break
        end
        j = skip_space(text, next_char + 1)
    end
    return found
end

--- The index of the `n`-th element of the array opening at `i`.
--- @param text string Valid JSON
--- @param i integer The index of the opening bracket
--- @param n integer 1-based
--- @return integer|nil value Nil when the array has fewer elements
local function element(text, i, n)
    local j = skip_space(text, i + 1)
    for _ = 2, n do
        if not j or text:sub(j, j) == "]" then
            return nil
        end
        local next_char = skip_space(text, assert(value_end(text, j)) + 1)
        if not next_char or text:sub(next_char, next_char) ~= "," then
            return nil
        end
        j = skip_space(text, next_char + 1)
    end
    if not j or text:sub(j, j) == "]" then
        return nil
    end
    return j
end

--- The index of the value `step` names in the object or array at `i`.
--- @param text string Valid JSON
--- @param i integer The index of the value's container
--- @param step string|integer A key of an object, or a 1-based index into an array
--- @return integer|nil value Nil when the container has no such value
local function child(text, i, step)
    local open = text:sub(i, i)
    if type(step) == "number" then
        return open == "[" and element(text, i, step) or nil
    end
    if open ~= "{" then
        return nil
    end
    local value
    for _, member in ipairs(members(text, i)) do
        if member.key == step then
            value = member.value
        end
    end
    return value
end

--- The index of the value `path` names.
--- @param text string Valid JSON
--- @param path (string|integer)[]
--- @param from integer|nil The index of the value `path` starts at; the top-level value when nil
--- @return integer|nil value Nil when `path` names no value
local function find(text, path, from)
    local i = from or skip_space(text, 1)
    for _, step in ipairs(path) do
        if not i then
            return nil
        end
        i = child(text, i --[[@as integer]], step)
    end
    return i
end

--- The keys of an object in JSON text, in the order the text has them,
--- which a decoded Lua table does not keep.
--- @param text string Valid JSON
--- @param path (string|integer)[] To the object: a key of an object, or a 1-based index into an array
--- @param from integer|nil The index of the value `path` starts at (see `elements`); the top-level value when nil
--- @return string[]|nil keys Nil when `path` names no object
function M.object_keys(text, path, from)
    local i = find(text, path, from)
    if not i or text:sub(i, i) ~= "{" then
        return nil
    end
    return vim.tbl_map(function(member)
        return member.key
    end, members(text, i))
end

--- The index of each element of an array in JSON text, in one pass, for
--- `object_keys` to start at.
--- @param text string Valid JSON
--- @param path (string|integer)[] From the top-level value to the array
--- @return integer[]|nil indexes Nil when `path` names no array
function M.elements(text, path)
    local i = find(text, path)
    if not i or text:sub(i, i) ~= "[" then
        return nil
    end
    local found = {}
    local j = skip_space(text, i + 1)
    while j and text:sub(j, j) ~= "]" do
        table.insert(found, j)
        local next_char = skip_space(text, assert(value_end(text, j)) + 1)
        if not next_char or text:sub(next_char, next_char) ~= "," then
            break
        end
        j = skip_space(text, next_char + 1)
    end
    return found
end

return M
