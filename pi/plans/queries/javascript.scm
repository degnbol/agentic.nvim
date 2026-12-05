; Module-level variables with any value, in addition to the upstream tags
; query, which has only function values. Valid for the JavaScript, TypeScript
; and TSX grammars.

(program
  [
    (lexical_declaration
      (variable_declarator
        name: (identifier) @name) @definition.constant)
    (variable_declaration
      (variable_declarator
        name: (identifier) @name) @definition.constant)
  ])

(program
  (export_statement
    declaration: [
      (lexical_declaration
        (variable_declarator
          name: (identifier) @name) @definition.constant)
      (variable_declaration
        (variable_declarator
          name: (identifier) @name) @definition.constant)
    ]))
