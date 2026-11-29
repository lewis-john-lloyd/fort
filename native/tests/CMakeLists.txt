function(fort_test name)
  add_executable(${name} ${name}.cpp)
  target_link_libraries(${name} PRIVATE fort_core fort_warnings)
  add_test(NAME ${name} COMMAND ${name})
endfunction()

fort_test(robust_test)
