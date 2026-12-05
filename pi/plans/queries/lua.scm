; Definitions at the top level of a chunk with any value, in addition to the
; upstream tags query, which has only function values.

(chunk
  (assignment_statement
    (variable_list
      .
      name: (dot_index_expression
        field: (identifier) @name))) @definition.field)

(chunk
  (assignment_statement
    (variable_list
      .
      name: (identifier) @name)) @definition.variable)

(chunk
  (variable_declaration
    (assignment_statement
      (variable_list
        .
        name: (identifier) @name)) @definition.variable))
