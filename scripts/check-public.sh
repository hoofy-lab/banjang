#!/usr/bin/env bash
# Scan this distribution, including hidden files and this script. Never echo matches.
set -eu
export LC_ALL=C
cd -- "$(dirname -- "$0")/.."
deny=./scripts/denylist.txt
[[ -r "$deny" ]] || { echo "Cannot read $deny" >&2; exit 2; }

# UTF-8 byte ranges for Hangul, including jamo, extensions and halfwidth forms.
hangul=$'\xe1[\x84-\x87][\x80-\xbf]|\xe3\x80[\xae\xaf]|\xe3(\x84[\xb0-\xbf]|\x85[\x80-\xbf]|\x86[\x80-\x8f])'
hangul+=$'|\xea\xa5[\xa0-\xbf]|(\xea[\xb0-\xbf]|[\xeb\xec][\x80-\xbf]|\xed[\x80-\x9f])[\x80-\xbf]'
hangul+=$'|\xef(\xbe[\xa0-\xbf]|\xbf[\x80-\x9c])'
drive='(^|[^[:alpha:]])[A-Za-z]:[\\/]'  # a drive letter, not the tail of a URL scheme such as https://
prefix='sk-''ant-'
email='[[:alnum:]_.%+-]+@[[:alnum:].-]+\.[[:alpha:]]{2,}'
literal='[[:xdigit:]]{32,}|[[:alnum:]+/]{32,}|[[:alnum:]+/]{31}=|[[:alnum:]+/]{30}=='
pattern="$hangul|$drive|$prefix|$email|$literal"

# Ignore empty lines and accept a list checked out with CRLF line endings.
words=$(sed -e 's/\r$//' -e '/^[[:space:]]*$/d' "$deny")
status=0
scan() {
    local hits rc locations
    if hits=$(grep -arnH --exclude-dir=.git "$@" .); then
        locations=$(printf '%s\n' "$hits" | cut -d: -f1,2)
        if [[ $1 == -F ]]; then
            locations=$(printf '%s\n' "$locations" | sed '\|^\./scripts/denylist\.txt:|d')
        fi
        if [[ -n "$locations" ]]; then
            printf '%s\n' "$locations"
            status=1
        fi
    else
        rc=$?
        if (( rc != 1 )); then exit "$rc"; fi
    fi
}
scan -E -e "$pattern"
# Only skip the definition file for the literal words it defines.
if [[ -n "$words" ]]; then
    scan -F -i -e "$words"
fi
exit "$status"
