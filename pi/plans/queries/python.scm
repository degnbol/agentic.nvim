; Definitions in addition to the upstream tags query, which has only
; functions, classes and assignments directly in the module.

; Class attributes.
(class_definition
  body: (block
    (expression_statement
      (assignment
        left: (identifier) @name) @definition.field)))

; Module-level assignments in the blocks of an if or try statement.
(module
  (if_statement
    consequence: (block
      (expression_statement
        (assignment
          left: (identifier) @name) @definition.constant))))

(module
  (if_statement
    alternative: (elif_clause
      consequence: (block
        (expression_statement
          (assignment
            left: (identifier) @name) @definition.constant)))))

(module
  (if_statement
    alternative: (else_clause
      body: (block
        (expression_statement
          (assignment
            left: (identifier) @name) @definition.constant)))))

(module
  (try_statement
    body: (block
      (expression_statement
        (assignment
          left: (identifier) @name) @definition.constant))))

(module
  (try_statement
    (except_clause
      (block
        (expression_statement
          (assignment
            left: (identifier) @name) @definition.constant)))))

(module
  (try_statement
    (else_clause
      body: (block
        (expression_statement
          (assignment
            left: (identifier) @name) @definition.constant)))))
